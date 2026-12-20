// hwt: Task icons (heyWebTeam fork, 28 Nov 2026; docs/hwt-task-icons.md).
// Event Inbox worker threads show what kind of task they are (Fillout, Make,
// n8n...) in the row's tile instead of the runner's glyph. The key rides on the
// existing `startedBy.icon` field as "hwt:<key>", so Convex and the mirror need
// no change. The library, folder defaults and display mode live in runner.json
// under `hwt.icons`; the Mac app reads them from its own runner.
// Everything here is ours: upstream files only get small `// hwt:` hooks.
import { isDeepStrictEqual } from 'node:util';
import { peekRunnerJson, readRunnerJson, writeRunnerJson, type RunnerJson } from '../config.ts';
import { ErrorCode, RpcError, type ThreadStartedBy, type ThreadSummary } from '../protocol.ts';

const HWT_ICON_PREFIX = 'hwt:';
// The Event Inbox workers' folders on harry-core, Magpie's included.
export const EVENT_INBOX_FOLDERS: readonly string[] = [
  '/home/harry/event-inbox-worker',
  '/home/harry/event-inbox-worker-magpie',
];

type IconEntry = { title: string; picture?: string; symbol?: string };
type IconMode = 'task' | 'folder';
export type TaskIcons = {
  mode: IconMode;
  // The key drawn for a thread whose folder matches but names a key the
  // library doesn't have; "" keeps the normal tile. A thread in no matching
  // folder keeps the normal tile whatever this says.
  folderFallback: string;
  // Folder path -> key. Longest matching prefix wins.
  folders: Record<string, string>;
  library: Record<string, IconEntry>;
};

// What runner.json keeps: only what differs from the defaults, and the
// default library keys and folders taken out.
type StoredIcons = Partial<TaskIcons> & { removed?: string[]; removedFolders?: string[] };

// The one copy of the defaults: the app's built-in copy
// (shared/hwt-icons/defaults.json) is only for a runner that hasn't answered,
// and hwt-task-icons.test.ts fails when it drifts from this. A picture is a
// name the app bundles: `full/<file>` for the square app icons
// (shared/hwt-icons/full), `<name>.png` for the cut-out marks
// (shared/hwt-icons/<name>.svg). A symbol is drawn when the picture can't be.
const DEFAULT_LIBRARY: Record<string, IconEntry> = {
  'event-inbox': { title: 'Event Inbox', symbol: 'tray.full' },
  fillout: { title: 'Fillout', picture: 'full/fillout.png' },
  'fillout-mark': { title: 'Fillout (mark)', picture: 'fillout.png' },
  make: { title: 'Make', picture: 'full/make.png' },
  'make-mark': { title: 'Make (mark)', picture: 'make.png' },
  n8n: { title: 'n8n', picture: 'full/n8n.png' },
  'n8n-mark': { title: 'n8n (mark)', picture: 'n8n.png' },
  airtable: { title: 'Airtable', picture: 'full/airtable.png' },
  'airtable-mark': { title: 'Airtable (mark)', picture: 'airtable.png' },
  zite: { title: 'Zite', picture: 'full/zite.svg', symbol: 'square.stack.3d.up' },
  'zite-mark': { title: 'Zite (mark)', symbol: 'square.stack.3d.up' },
  splose: { title: 'Splose', picture: 'full/splose.png', symbol: 'cross.case' },
  'splose-mark': { title: 'Splose (mark)', symbol: 'cross.case' },
  stripe: { title: 'Stripe', picture: 'full/stripe.png' },
  'stripe-mark': { title: 'Stripe (mark)', picture: 'stripe.png' },
  missive: { title: 'Missive', picture: 'full/missive.png', symbol: 'envelope.badge' },
  'missive-mark': { title: 'Missive (mark)', symbol: 'envelope.badge' },
  gmail: { title: 'Gmail', picture: 'full/gmail.png' },
  'gmail-mark': { title: 'Gmail (mark)', picture: 'gmail.png' },
  slack: { title: 'Slack', picture: 'full/slack.png' },
  'slack-mark': { title: 'Slack (mark)', picture: 'slack.png' },
  aircall: { title: 'Aircall', picture: 'full/aircall.png', symbol: 'phone' },
  'aircall-mark': { title: 'Aircall (mark)', symbol: 'phone' },
  whatsapp: { title: 'WhatsApp', picture: 'full/whatsapp.png' },
  'whatsapp-mark': { title: 'WhatsApp (mark)', picture: 'whatsapp.png' },
  calendar: { title: 'Booking / Calendar', picture: 'full/calendar.png' },
  'calendar-mark': { title: 'Booking / Calendar (mark)', picture: 'googlecalendar.svg' },
  github: { title: 'GitHub', picture: 'full/github.png' },
  'github-mark': { title: 'GitHub (mark)', picture: 'github.png' },
  executor: { title: 'Executor', picture: 'full/executor.png', symbol: 'bolt.horizontal' },
  'executor-mark': { title: 'Executor (mark)', symbol: 'bolt.horizontal' },
  folder: { title: 'Folder', symbol: 'folder' },
};

export function defaultTaskIcons(): TaskIcons {
  return {
    mode: 'task',
    folderFallback: '',
    folders: Object.fromEntries(EVENT_INBOX_FOLDERS.map((dir) => [dir, 'event-inbox'])),
    library: structuredClone(DEFAULT_LIBRARY),
  };
}

const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
function isIconKey(k: unknown): k is string {
  return typeof k === 'string' && KEY_RE.test(k);
}

function bad(msg: string): RpcError {
  return new RpcError(ErrorCode.badParams, msg);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function cleanEntry(key: string, v: unknown): IconEntry {
  if (!isObject(v)) throw bad(`icon ${key} must be an object`);
  const s = (x: unknown, max: number) => (typeof x === 'string' ? x.trim().slice(0, max) : '');
  const title = s(v.title, 60) || key;
  const picture = s(v.picture, 1024);
  const symbol = s(v.symbol, 80);
  if (!picture && !symbol) throw bad(`icon ${key} needs a picture or a symbol`);
  return { title, ...(picture ? { picture } : {}), ...(symbol ? { symbol } : {}) };
}

// Checks and normalises the parts of a settings object that are there
// (hwt.icons.save's icons, runner.json's hwt.icons); a part left out stays out.
export function cleanTaskIcons(v: unknown): Partial<TaskIcons> {
  if (!isObject(v)) throw bad('icons must be an object');
  const out: Partial<TaskIcons> = {};
  if (v.mode !== undefined) {
    if (v.mode !== 'task' && v.mode !== 'folder') throw bad('mode must be "task" or "folder"');
    out.mode = v.mode;
  }
  if (v.library !== undefined) {
    if (!isObject(v.library)) throw bad('library must be an object');
    const library: Record<string, IconEntry> = {};
    for (const [k, e] of Object.entries(v.library)) {
      if (!isIconKey(k)) throw bad(`"${k}" isn't a usable icon key (a-z, 0-9, . _ -)`);
      library[k] = cleanEntry(k, e);
    }
    out.library = library;
  }
  if (v.folders !== undefined) {
    if (!isObject(v.folders)) throw bad('folders must be an object');
    const folders: Record<string, string> = {};
    for (const [p, k] of Object.entries(v.folders)) {
      const dir = p.trim().replace(/\/+$/, '');
      if (!dir) continue;
      if (!isIconKey(k)) throw bad(`folder ${p} needs an icon key`);
      folders[dir] = k;
    }
    out.folders = folders;
  }
  if (v.folderFallback !== undefined) {
    const fb = v.folderFallback ?? '';
    if (fb !== '' && !isIconKey(fb)) throw bad('folderFallback must be an icon key or ""');
    out.folderFallback = fb as string;
  }
  return out;
}

// runner.json's lists of the defaults taken out: library keys, and folders.
function cleanRemoved(v: unknown): string[] {
  if (!Array.isArray(v) || !v.every(isIconKey)) throw bad('removed must be a list of icon keys');
  return v;
}
function cleanRemovedFolders(v: unknown): string[] {
  if (!Array.isArray(v) || !v.every((p) => typeof p === 'string' && p !== '')) throw bad('removedFolders must be a list of folders');
  return v as string[];
}

// The settings in use: the defaults, less the default keys and folders
// stored as removed, with the stored parts over them (library entries and
// folders key by key). A whole copy saved before only the differences were
// kept merges its library as it always did, and gains a default folder it
// didn't have (the Magpie worker's). A broken runner.json entry, a bad
// `removed` or `removedFolders` included, falls back to the defaults rather
// than failing reads.
export function mergeTaskIcons(stored: unknown): TaskIcons {
  const d = defaultTaskIcons();
  if (stored === undefined || stored === null) return d;
  let u: Partial<TaskIcons>;
  let removed: string[];
  let removedFolders: string[];
  try {
    u = cleanTaskIcons(stored);
    const s = stored as StoredIcons;
    removed = s.removed === undefined ? [] : cleanRemoved(s.removed);
    removedFolders = s.removedFolders === undefined ? [] : cleanRemovedFolders(s.removedFolders);
  } catch {
    return d;
  }
  for (const k of removed) delete d.library[k];
  for (const dir of removedFolders) delete d.folders[dir];
  return {
    mode: u.mode ?? d.mode,
    folderFallback: u.folderFallback ?? d.folderFallback,
    folders: { ...d.folders, ...u.folders },
    library: { ...d.library, ...u.library },
  };
}

// What runner.json keeps for a whole settings object (what the panel shows):
// only what differs from the defaults, so a default changed here later still
// reaches a runner that has saved. A default key left out of the library goes
// in `removed`, a default folder left out of folders in `removedFolders`, so
// it stays out; a save without a library or folders removes nothing.
function storedTaskIcons(icons: Partial<TaskIcons>): StoredIcons {
  const d = defaultTaskIcons();
  const out: StoredIcons = {};
  if (icons.mode !== undefined && icons.mode !== d.mode) out.mode = icons.mode;
  if (icons.folderFallback !== undefined && icons.folderFallback !== d.folderFallback) out.folderFallback = icons.folderFallback;
  const folders = icons.folders;
  if (folders !== undefined) {
    const changed = Object.entries(folders).filter(([dir, k]) => !Object.hasOwn(d.folders, dir) || d.folders[dir] !== k);
    if (changed.length) out.folders = Object.fromEntries(changed);
    const removedFolders = Object.keys(d.folders).filter((dir) => !Object.hasOwn(folders, dir));
    if (removedFolders.length) out.removedFolders = removedFolders;
  }
  const library = icons.library;
  if (library !== undefined) {
    const changed = Object.entries(library).filter(([k, e]) => !isDeepStrictEqual(e, d.library[k]));
    if (changed.length) out.library = Object.fromEntries(changed);
    const removed = Object.keys(d.library).filter((k) => !Object.hasOwn(library, k));
    if (removed.length) out.removed = removed;
  }
  return out;
}

type WithHwt = RunnerJson & { hwt?: { icons?: unknown } };

export function getTaskIcons(home: string): TaskIcons {
  return mergeTaskIcons((peekRunnerJson(home) as WithHwt).hwt?.icons);
}

// Takes the whole settings and keeps only what differs from the defaults
// (storedTaskIcons); answers with the settings now in use.
export function saveTaskIcons(home: string, v: unknown): TaskIcons {
  const icons = storedTaskIcons(cleanTaskIcons(v));
  const json = readRunnerJson(home) as WithHwt;
  json.hwt = { ...(json.hwt ?? {}), icons };
  writeRunnerJson(home, json);
  return mergeTaskIcons(icons);
}

// The key a thread carries, if any.
export function taskIconKey(startedBy: ThreadStartedBy | undefined): string | undefined {
  const icon = startedBy?.icon;
  return icon && icon.startsWith(HWT_ICON_PREFIX) ? icon.slice(HWT_ICON_PREFIX.length) : undefined;
}

// The byline a thread with no startedBy gets, so the key has somewhere to live.
const STAND_IN: ThreadStartedBy = { kind: 'tool', label: 'Task' };

// startedBy with the task icon set ("" clears it). Cleared, the stand-in goes
// too: a thread with no byline of its own got none back and showed "Started
// by Task" (a tool started with --from Task and nothing else loses its line
// the same way).
export function withTaskIcon(startedBy: ThreadStartedBy | undefined, key: string): ThreadStartedBy | undefined {
  if (!key) {
    if (!startedBy || !taskIconKey(startedBy)) return startedBy;
    const { icon: _drop, ...rest } = startedBy;
    return isDeepStrictEqual(rest, STAND_IN) ? undefined : rest;
  }
  return { ...(startedBy ?? STAND_IN), icon: HWT_ICON_PREFIX + key };
}

// The runner pieces the RPCs need (Runner fits).
export type IconRunner = {
  threads: Map<string, { rec: { id: string; startedBy?: ThreadStartedBy } }>;
  markDirty(st: never): void;
  summary(st: never): ThreadSummary;
};

export function setThreadTaskIcon(runner: IconRunner, threadId: string, key: string): { thread: ThreadSummary } {
  if (key !== '' && !isIconKey(key)) throw bad(`"${key}" isn't a usable icon key (a-z, 0-9, . _ -)`);
  const st = runner.threads.get(threadId);
  if (!st) throw new RpcError(ErrorCode.threadNotFound, `No thread ${threadId} on this runner. Set its icon on the runner that has it.`);
  const next = withTaskIcon(st.rec.startedBy, key);
  if (next) st.rec.startedBy = next;
  else delete st.rec.startedBy;
  runner.markDirty(st as never);
  return { thread: runner.summary(st as never) };
}

export function hwtTaskIconMethods(deps: {
  home: string;
  runner: IconRunner;
  publish: (n: { method: string; params: unknown }) => void;
}): Record<string, (p: Record<string, unknown>) => unknown> {
  return {
    // The defaults too, for the app's "Reset to defaults".
    'hwt.icons.get': () => ({ icons: getTaskIcons(deps.home), defaults: defaultTaskIcons() }),
    'hwt.icons.save': (p) => {
      const icons = saveTaskIcons(deps.home, p.icons);
      deps.publish({ method: 'hwt.icons.updated', params: { icons } });
      return { icons };
    },
    'hwt.threadIcon.set': (p) => {
      if (typeof p.threadId !== 'string' || !p.threadId) throw bad('threadId required');
      if (typeof p.key !== 'string') throw bad('key must be a string ("" clears it)');
      return setThreadTaskIcon(deps.runner, p.threadId, p.key.trim());
    },
  };
}
