// hwt: worktrees by default for code repos (src/hwt/worktree-default.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/fakes.ts';
import { makeRepo, harness, sh, until, write } from '../helpers/worktrees-harness.ts';
import { BUSY_WINDOW_MS, busyWith, codeRepoTop, defaultWorktreePatch, mayWantDefault, worktreeDefaultSettings } from '../../src/hwt/worktree-default.ts';

function codeRepo(): { root: string; main: string } {
  const r = makeRepo('');
  write(r.main, { 'package.json': '{"name":"proj"}\n' });
  sh(r.main, 'git add -A && git commit -qm pkg');
  return r;
}

function settings(home: string, s: Record<string, unknown>): void {
  const f = path.join(home, 'runner.json');
  let old: Record<string, unknown> = {};
  try {
    old = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    // none yet
  }
  fs.writeFileSync(f, JSON.stringify({ ...old, ...s }));
}

test('modes come from runner.json, busy by default', () => {
  const home = tmpDir();
  assert.deepEqual(worktreeDefaultSettings(home), { mode: 'busy', exclude: [] });
  for (const [v, mode] of [['always', 'always'], ['off', 'off'], ['busy', 'busy'], [false, 'off'], [true, 'always'], ['nonsense', 'busy']] as const) {
    settings(home, { hwtWorktreeDefault: v, hwtWorktreeExclude: ['/x', 3] });
    assert.deepEqual(worktreeDefaultSettings(home), { mode, exclude: ['/x'] });
  }
});

test('only the main checkout of a code repo on main counts', () => {
  const { root, main } = codeRepo();
  assert.equal(codeRepoTop(path.join(main, 'runner')), main);
  // Not code: no build manifest at the top (projects-hub's ~/Projects).
  assert.equal(codeRepoTop(makeRepo('').main), undefined);
  // Not in git at all.
  assert.equal(codeRepoTop(fs.realpathSync(tmpDir())), undefined);
  // A linked worktree: its .git is a file.
  sh(main, `git worktree add -q -b side ${path.join(root, 'side')} main`);
  assert.equal(codeRepoTop(path.join(root, 'side')), undefined);
  // The main checkout on another branch.
  sh(main, 'git checkout -q -b other');
  assert.equal(codeRepoTop(main), undefined);
});

test('busy means another open thread in the main checkout, running or lately active', () => {
  const { main } = codeRepo();
  const now = Date.parse('2026-12-19T20:00:00Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const threads = [
    { id: 'self', cwd: main, status: 'running' },
    { id: 'archived', cwd: main, status: 'running', archivedAt: ago(1) },
    { id: 'old', cwd: path.join(main, 'runner'), status: 'idle', lastActivityAt: ago(BUSY_WINDOW_MS + 1) },
    { id: 'elsewhere', cwd: path.dirname(main), status: 'running' },
  ];
  assert.deepEqual(busyWith(main, 'self', threads, now), []);
  assert.deepEqual(busyWith(main, 'self', [...threads, { id: 'run', cwd: path.join(main, 'runner'), status: 'running' }], now).map((t) => t.id), ['run']);
  assert.deepEqual(busyWith(main, 'self', [...threads, { id: 'recent', cwd: main, status: 'idle', lastActivityAt: ago(60_000) }], now).map((t) => t.id), ['recent']);
});

test('the three modes, and exclusions', () => {
  const { main } = codeRepo();
  const home = tmpDir();
  const now = Date.now();
  const other = [{ id: 'b', cwd: main, status: 'running' }];
  // busy (the default): only with another thread there.
  assert.equal(defaultWorktreePatch(home, main, 'a', [], now), undefined);
  const made = defaultWorktreePatch(home, main, 'a', other, now);
  assert.equal(made?.patch.folder, main);
  assert.equal(made?.patch.setup, undefined, 'no setup, check or teardown');
  assert.ok(made?.patch.keep?.includes('node_modules'), 'a reusable slot');
  assert.match(made!.why, /Another thread is working in/);
  settings(home, { hwtWorktreeDefault: 'always' });
  assert.match(defaultWorktreePatch(home, main, 'a', [], now)!.why, /always/);
  settings(home, { hwtWorktreeDefault: 'off' });
  assert.equal(mayWantDefault(home, main), false);
  assert.equal(defaultWorktreePatch(home, main, 'a', other, now), undefined);
  settings(home, { hwtWorktreeDefault: 'always', hwtWorktreeExclude: [path.dirname(main)] });
  assert.equal(defaultWorktreePatch(home, main, 'a', other, now), undefined);
});

test('a second thread in a busy code repo with no patch gets a worktree slot; the first stays put', async () => {
  const { root, main } = codeRepo();
  const h = harness();
  const first = h.runner.create({ text: 'One', accountId: 'claude-3', cwd: main });
  await until(() => h.adapter.sessions.length === 1, 'the first CLI to start');
  assert.equal(h.adapter.last.opts.cwd, main);
  assert.equal(h.runner.get(first.thread.id).worktree, undefined);

  const second = h.runner.create({ text: 'Two', accountId: 'claude-3', cwd: path.join(main, 'runner') });
  await until(() => h.adapter.sessions.length === 2, 'the second CLI to start');
  const wt = path.join(root, 'proj-threads', 'slot-1');
  assert.equal(h.adapter.last.opts.cwd, path.join(wt, 'runner'));
  assert.equal(h.runner.get(second.thread.id).worktree?.path, wt);
  const notes = h.events(second.thread.id).filter((e) => e.type === 'system.note').map((e) => e.text);
  assert.match(notes[0], /Another thread is working in .*proj, so this one gets a worktree of its own\./);
  assert.match(notes[1], /Working in a worktree of its own/);

  // worktree: false (the runner's own helper threads) still starts where asked.
  const third = h.runner.create({ text: 'Three', accountId: 'claude-3', cwd: main, worktree: false });
  await until(() => h.adapter.sessions.length === 3, 'the third CLI to start');
  assert.equal(h.adapter.last.opts.cwd, main);
  assert.equal(h.runner.get(third.thread.id).worktree, undefined);
});
