// hwt: Task icons (heyWebTeam fork, 28 Nov 2026; docs/hwt-task-icons.md).
// Event Inbox worker threads show what kind of task they are (Fillout, Make,
// n8n...) in the row's tile instead of the runner's glyph. The key rides on the
// existing `startedBy.icon` field as "hwt:<key>", so Convex and the mirror need
// no change. The library, folder defaults and display mode live in runner.json
// under `hwt.icons`; the Mac app reads them from its own runner.
// Everything here is ours: upstream files only get small `// hwt:` hooks.
import { peekRunnerJson, readRunnerJson, writeRunnerJson, type RunnerJson } from '../config.ts';
import { ErrorCode, RpcError, type ThreadStartedBy, type ThreadSummary } from '../protocol.ts';

export const HWT_ICON_PREFIX = 'hwt:';
export const EVENT_INBOX_FOLDER = '/home/harry/event-inbox-worker';

export type IconEntry = { title: string; picture?: string; symbol?: string };
export type IconMode = 'task' | 'folder';
export type TaskIcons = {
  mode: IconMode;
  // Key for a folder with no entry of its own; "" keeps the normal tile.
  folderFallback: string;
  // Folder path -> key. Longest matching prefix wins.
  folders: Record<string, string>;
  library: Record<string, IconEntry>;
};

export const DEFAULT_LIBRARY: Record<string, IconEntry> = {
  'event-inbox': { title: 'Event Inbox', symbol: 'tray.full' },
  fillout: { title: 'Fillout', picture: 'fillout.png' },
  make: { title: 'Make', picture: 'make.png' },
  n8n: { title: 'n8n', picture: 'n8n.png' },
  airtable: { title: 'Airtable', picture: 'airtable.png' },
  zite: { title: 'Zite', symbol: 'square.stack.3d.up' },
  splose: { title: 'Splose', symbol: 'cross.case' },
  stripe: { title: 'Stripe', picture: 'stripe.png' },
  missive: { title: 'Missive', symbol: 'envelope.badge' },
  gmail: { title: 'Gmail', picture: 'gmail.png' },
  slack: { title: 'Slack', picture: 'slack.png' },
  aircall: { title: 'Aircall', symbol: 'phone' },
  whatsapp: { title: 'WhatsApp', picture: 'whatsapp.png' },
  calendar: { title: 'Booking / Calendar', picture: 'googlecalendar.png' },
  github: { title: 'GitHub', picture: 'github.png' },
  executor: { title: 'Executor', symbol: 'bolt.horizontal' },
  folder: { title: 'Folder', symbol: 'folder' },
};

export function defaultTaskIcons(): TaskIcons {
  return {
    mode: 'task',
    folderFallback: '',
    folders: { [EVENT_INBOX_FOLDER]: 'event-inbox' },
    library: structuredClone(DEFAULT_LIBRARY),
  };
}

const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export function isIconKey(k: unknown): k is string {
  return typeof k === 'string' && KEY_RE.test(k);
}

function bad(msg: string): RpcError {
  return new RpcError(ErrorCode.badParams, msg);
}

function cleanEntry(key: string, v: unknown): IconEntry {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(`icon ${key} must be an object`);
  const o = v as Record<string, unknown>;
  const s = (x: unknown, max: number) => (typeof x === 'string' ? x.trim().slice(0, max) : '');
  const title = s(o.title, 60) || key;
  const picture = s(o.picture, 1024);
  const symbol = s(o.symbol, 80);
  if (!picture && !symbol) throw bad(`icon ${key} needs a picture or a symbol`);
  return { title, ...(picture ? { picture } : {}), ...(symbol ? { symbol } : {}) };
}

// Checks and normalises a whole settings object (hwt.icons.save, runner.json).
export function cleanTaskIcons(v: unknown): TaskIcons {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('icons must be an object');
  const o = v as Record<string, unknown>;
  const mode = o.mode === undefined ? 'task' : o.mode;
  if (mode !== 'task' && mode !== 'folder') throw bad('mode must be "task" or "folder"');
  const library: Record<string, IconEntry> = {};
  if (o.library !== undefined) {
    if (!o.library || typeof o.library !== 'object' || Array.isArray(o.library)) throw bad('library must be an object');
    for (const [k, e] of Object.entries(o.library as Record<string, unknown>)) {
      if (!isIconKey(k)) throw bad(`"${k}" isn't a usable icon key (a-z, 0-9, . _ -)`);
      library[k] = cleanEntry(k, e);
    }
  }
  const folders: Record<string, string> = {};
  if (o.folders !== undefined) {
    if (!o.folders || typeof o.folders !== 'object' || Array.isArray(o.folders)) throw bad('folders must be an object');
    for (const [p, k] of Object.entries(o.folders as Record<string, unknown>)) {
      const dir = p.trim().replace(/\/+$/, '');
      if (!dir) continue;
      if (!isIconKey(k)) throw bad(`folder ${p} needs an icon key`);
      folders[dir] = k;
    }
  }
  const fb = o.folderFallback ?? '';
  if (fb !== '' && !isIconKey(fb)) throw bad('folderFallback must be an icon key or ""');
  return { mode, folderFallback: fb as string, folders, library };
}

// Defaults, with the user's settings over them key by key. A broken
// runner.json entry falls back to the defaults rather than failing reads.
export function mergeTaskIcons(user: unknown): TaskIcons {
  const d = defaultTaskIcons();
  if (user === undefined || user === null) return d;
  let u: TaskIcons;
  try {
    u = cleanTaskIcons(user);
  } catch {
    return d;
  }
  const raw = user as Record<string, unknown>;
  return {
    mode: u.mode,
    folderFallback: raw.folderFallback === undefined ? d.folderFallback : u.folderFallback,
    folders: raw.folders === undefined ? d.folders : u.folders,
    library: { ...d.library, ...u.library },
  };
}

type WithHwt = RunnerJson & { hwt?: { icons?: unknown } };

export function getTaskIcons(home: string): TaskIcons {
  return mergeTaskIcons((peekRunnerJson(home) as WithHwt).hwt?.icons);
}

// Saves the whole settings as given (what the panel shows), so a removed
// default stays removed.
export function saveTaskIcons(home: string, v: unknown): TaskIcons {
  const icons = cleanTaskIcons(v);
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

// startedBy with the task icon set ("" clears it). A thread with no startedBy
// gets a tool byline labelled "Task" so the key has somewhere to live.
export function withTaskIcon(startedBy: ThreadStartedBy | undefined, key: string): ThreadStartedBy | undefined {
  if (!key) {
    if (!startedBy || !taskIconKey(startedBy)) return startedBy;
    const { icon: _drop, ...rest } = startedBy;
    return rest;
  }
  return { ...(startedBy ?? { kind: 'tool', label: 'Task' }), icon: HWT_ICON_PREFIX + key };
}

// What a tile shows for a thread: the task's key, else its folder's, else the
// fallback for a thread in no project, else undefined (the normal tile).
export function resolveIconKey(icons: TaskIcons, t: { startedBy?: ThreadStartedBy; cwd?: string; inProject?: boolean }): string | undefined {
  const has = (k: string | undefined) => (k && icons.library[k] ? k : undefined);
  if (icons.mode === 'task') {
    const k = has(taskIconKey(t.startedBy));
    if (k) return k;
  }
  if (t.cwd) {
    const cwd = t.cwd.replace(/\/+$/, '');
    let best: string | undefined;
    for (const dir of Object.keys(icons.folders)) {
      if ((cwd === dir || cwd.startsWith(dir + '/')) && (!best || dir.length > best.length)) best = dir;
    }
    const k = best ? has(icons.folders[best]) : undefined;
    if (k) return k;
  }
  if (!t.inProject) return has(icons.folderFallback || undefined);
  return undefined;
}

// Router/worker helper: a first guess from an Event Inbox item's source and
// title, before the worker has found where the failure really is.
export function guessIconKey(source: string | undefined, title: string | undefined): string {
  const s = (source ?? '').toLowerCase();
  const t = (title ?? '').toLowerCase();
  const pairs: [RegExp, string][] = [
    [/\bmake\b|scenario/, 'make'],
    [/\bn8n\b/, 'n8n'],
    [/fillout|\bform\b/, 'fillout'],
    [/airtable/, 'airtable'],
    [/\bzite\b/, 'zite'],
    [/splose/, 'splose'],
    [/stripe|payment|invoice|refund/, 'stripe'],
    [/booking|appointment|calendar|diary/, 'calendar'],
    [/aircall|\bsms\b|voicemail/, 'aircall'],
    [/whatsapp/, 'whatsapp'],
    [/github/, 'github'],
  ];
  for (const [re, k] of pairs) if (re.test(s)) return k;
  for (const [re, k] of pairs) if (re.test(t)) return k;
  if (/missive/.test(s)) return 'missive';
  if (/gmail|email/.test(s)) return 'gmail';
  if (/slack/.test(s)) return 'slack';
  return 'event-inbox';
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
    'hwt.icons.get': () => ({ icons: getTaskIcons(deps.home) }),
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
