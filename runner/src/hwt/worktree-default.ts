// hwt: worktrees by default for code repos (Harry, 19 Dec 2026).
//
// Upstream gives a thread its own worktree only when the repo opts in with a
// patch (docs/thread-worktrees.md). On 19 Dec two agents shared the
// threadbear-lab checkout and one's build swapped the source under the
// other's. So a repo that hasn't opted in gets one too, by runner.json's
// `hwtWorktreeDefault`:
//
//   "busy"   (the default) only when another open thread on this runner is
//            already working in the same main checkout (active in the last
//            BUSY_WINDOW_MS, or running now);
//   "always" every new thread in a code repo's main checkout;
//   "off"    upstream's behaviour: patches only.
//
// `hwtWorktreeExclude` (runner.json, a list of folders) leaves repos out.
// Only a code repo counts (a build manifest at its top), so ~/Projects
// (projects-hub, notes and nested repos only) never moves into a worktree,
// and only a thread in the main checkout itself, never one already in a
// worktree. A repo's own patch always wins: with one, nothing here runs.
// The made-up patch has no setup, check or teardown; `keep` makes the
// worktree a reusable slot that keeps installed and built folders, so a
// cold build is paid once per slot rather than once per thread.
import fs from 'node:fs';
import path from 'node:path';
import { readJsonSync } from '../fsutil.ts';
import { realPath } from '../platform.ts';
import type { WorktreePatch } from '../patches.ts';

export type WorktreeDefaultMode = 'busy' | 'always' | 'off';

export const DEFAULT_MODE: WorktreeDefaultMode = 'busy';
export const BUSY_WINDOW_MS = 2 * 3600_000;
export const DEFAULT_PATCH_ID = 'hwt-default';
export const DEFAULT_KEEP = ['node_modules', 'target', '.build', '.venv'];
const CODE_MARKERS = ['package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'setup.py', 'Gemfile', 'composer.json', 'build.gradle', 'build.gradle.kts', 'pom.xml', 'Package.swift', 'deno.json', 'CMakeLists.txt', 'Makefile'];

type Settings = { hwtWorktreeDefault?: unknown; hwtWorktreeExclude?: unknown };

export function worktreeDefaultSettings(home: string): { mode: WorktreeDefaultMode; exclude: string[] } {
  const s = readJsonSync<Settings>(path.join(home, 'runner.json')) ?? {};
  const m = s.hwtWorktreeDefault;
  const mode: WorktreeDefaultMode = m === 'always' || m === 'off' || m === 'busy' ? m : m === false ? 'off' : m === true ? 'always' : DEFAULT_MODE;
  const exclude = Array.isArray(s.hwtWorktreeExclude) ? s.hwtWorktreeExclude.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
  return { mode, exclude };
}

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// The top of the code repo whose main checkout `cwd` is in, or undefined:
// not in git, in a linked worktree or submodule (its `.git` is a file), or
// no build manifest at the top. Synchronous and cheap: no git process.
export function codeRepoTop(cwd: string): string | undefined {
  let d = path.resolve(cwd);
  for (;;) {
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(path.join(d, '.git'));
    } catch {
      st = undefined;
    }
    if (st) {
      if (!st.isDirectory()) return undefined;
      // On main itself: worktrees are made from main, and a repo on another
      // branch (or one whose trunk is master) would only get a "couldn't make" note.
      let head = '';
      try {
        head = fs.readFileSync(path.join(d, '.git', 'HEAD'), 'utf8').trim();
      } catch {
        return undefined;
      }
      if (head !== 'ref: refs/heads/main') return undefined;
      return CODE_MARKERS.some((f) => fs.existsSync(path.join(d, f))) ? realPath(d) : undefined;
    }
    const up = path.dirname(d);
    if (up === d) return undefined;
    d = up;
  }
}

// Whether `mayWantWorktree` should say yes for `cwd` without a patch.
export function mayWantDefault(home: string, cwd: string): boolean {
  const { mode, exclude } = worktreeDefaultSettings(home);
  if (mode === 'off') return false;
  const top = codeRepoTop(cwd);
  return !!top && !exclude.some((x) => inside(top, realPath(path.resolve(x))));
}

export type OpenThread = { id: string; cwd: string; archivedAt?: string; status?: string; lastActivityAt?: string; updatedAt?: string };

// The other open threads working in `top` (not in a worktree of it: those
// have their own folder), running now or active in the last BUSY_WINDOW_MS.
export function busyWith(top: string, self: string, threads: OpenThread[], now: number): OpenThread[] {
  return threads.filter((t) => {
    if (t.id === self || t.archivedAt || !t.cwd) return false;
    if (!inside(realPath(path.resolve(t.cwd)), top)) return false;
    if (t.status === 'running' || t.status === 'starting' || t.status === 'waiting') return true;
    const at = Date.parse(t.lastActivityAt ?? t.updatedAt ?? '');
    return Number.isFinite(at) && now - at < BUSY_WINDOW_MS;
  });
}

// The made-up patch for a thread in `cwd` with none of its own, and why, or
// undefined to start where asked.
export function defaultWorktreePatch(home: string, cwd: string, self: string, threads: OpenThread[], now: number): { patch: WorktreePatch; why: string } | undefined {
  if (!mayWantDefault(home, cwd)) return undefined;
  const top = codeRepoTop(cwd)!;
  const { mode } = worktreeDefaultSettings(home);
  let why: string;
  if (mode === 'always') {
    why = `New threads in code repos get a worktree of their own (runner.json hwtWorktreeDefault "always").`;
  } else {
    const busy = busyWith(top, self, threads, now);
    if (!busy.length) return undefined;
    why = `${busy.length === 1 ? 'Another thread is' : `${busy.length} other threads are`} working in ${top}, so this one gets a worktree of its own.`;
  }
  const patch: WorktreePatch = { patch: DEFAULT_PATCH_ID, file: path.join(top, '.threadbear', 'patches', `${DEFAULT_PATCH_ID}.ts`), folder: top, keep: [...DEFAULT_KEEP] };
  return { patch, why };
}
