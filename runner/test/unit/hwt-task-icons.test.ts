// hwt: task icons (src/hwt/task-icons.ts, docs/hwt-task-icons.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cleanTaskIcons, defaultTaskIcons, getTaskIcons, hwtTaskIconMethods, mergeTaskIcons, saveTaskIcons,
  setThreadTaskIcon, taskIconKey, withTaskIcon, EVENT_INBOX_FOLDERS, type IconRunner, type TaskIcons,
} from '../../src/hwt/task-icons.ts';
import { ErrorCode, RpcError, type PermissionMode, type ThreadStartedBy, type ThreadSummary } from '../../src/protocol.ts';
import { CallerGate, GATED_READS, OUTSIDE_KEY_REFUSED, type CallerGateDeps } from '../../src/rpc-gate.ts';

const ROOT = path.resolve(import.meta.dirname, '../../..');

function home(json: unknown = {}): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hwt-icons-'));
  fs.writeFileSync(path.join(d, 'runner.json'), JSON.stringify(json));
  return d;
}

// What runner.json keeps under hwt.icons.
function stored(h: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(h, 'runner.json'), 'utf8')).hwt.icons;
}

test('defaults: both Event Inbox worker folders map to event-inbox, task mode, no fallback', () => {
  const d = defaultTaskIcons();
  assert.equal(d.mode, 'task');
  assert.equal(d.folderFallback, '');
  assert.deepEqual(EVENT_INBOX_FOLDERS, ['/home/harry/event-inbox-worker', '/home/harry/event-inbox-worker-magpie']);
  assert.deepEqual(d.folders, Object.fromEntries(EVENT_INBOX_FOLDERS.map((dir) => [dir, 'event-inbox'])));
  assert.ok(d.library['event-inbox'] && d.library.fillout && d.library['fillout-mark']);
});

test('defaults: full app icons first, cut-outs as -mark, every picture bundled, and the app copy matches', () => {
  const d = defaultTaskIcons();
  assert.deepEqual(d.library.fillout, { title: 'Fillout', picture: 'full/fillout.png' });
  assert.deepEqual(d.library.zite, { title: 'Zite', picture: 'full/zite.svg', symbol: 'square.stack.3d.up' });
  assert.deepEqual(d.library['calendar-mark'], { title: 'Booking / Calendar (mark)', picture: 'googlecalendar.svg' });
  for (const [k, e] of Object.entries(d.library)) {
    if (!e.picture) continue;
    // full/<file> is the app's bundled full icon; any other name a cut-out by its stem.
    const file = e.picture.startsWith('full/') ? e.picture : e.picture.replace(/\.[^.]*$/, '') + '.svg';
    assert.ok(fs.existsSync(path.join(ROOT, 'shared/hwt-icons', file)), `${k}: ${e.picture} isn't a picture the app bundles`);
  }
  const appCopy = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared/hwt-icons/defaults.json'), 'utf8'));
  assert.deepEqual(appCopy, d, "shared/hwt-icons/defaults.json is the app's built-in copy of defaultTaskIcons(): write it again from them");
});

test('withTaskIcon sets, keeps the byline, and clears', () => {
  const sb: ThreadStartedBy = { kind: 'tool', label: 'Event Inbox', why: 'x' };
  const set = withTaskIcon(sb, 'make')!;
  assert.deepEqual(set, { kind: 'tool', label: 'Event Inbox', why: 'x', icon: 'hwt:make' });
  assert.equal(taskIconKey(set), 'make');
  assert.deepEqual(withTaskIcon(set, ''), { kind: 'tool', label: 'Event Inbox', why: 'x' });
  assert.deepEqual(withTaskIcon(undefined, 'fillout'), { kind: 'tool', label: 'Task', icon: 'hwt:fillout' });
  assert.equal(withTaskIcon(undefined, ''), undefined);
  // The stand-in byline goes with the icon, so the row doesn't say "Started by Task".
  assert.equal(withTaskIcon(withTaskIcon(undefined, 'fillout'), ''), undefined);
  // A byline with more to it than the stand-in stays.
  assert.deepEqual(withTaskIcon({ kind: 'tool', label: 'Task', why: 'inc_1', icon: 'hwt:make' }, ''), { kind: 'tool', label: 'Task', why: 'inc_1' });
  assert.deepEqual(withTaskIcon({ kind: 'thread', label: 'Task', threadId: 'p1', icon: 'hwt:make' }, ''), { kind: 'thread', label: 'Task', threadId: 'p1' });
  // An SF Symbol someone else set is left alone when clearing.
  const sym: ThreadStartedBy = { kind: 'tool', label: 'GitHub', icon: 'wrench' };
  assert.equal(taskIconKey(sym), undefined);
  assert.deepEqual(withTaskIcon(sym, ''), sym);
});

test('cleanTaskIcons rejects bad input and leaves out what was left out', () => {
  assert.throws(() => cleanTaskIcons({ mode: 'x' }));
  assert.throws(() => cleanTaskIcons({ library: { 'Bad Key': { title: 'x', symbol: 'a' } } }));
  assert.throws(() => cleanTaskIcons({ library: { ok: { title: 'x' } } }));
  assert.throws(() => cleanTaskIcons({ folderFallback: 'BAD!' }));
  assert.deepEqual(cleanTaskIcons({ folders: { '/a/b/': 'make' } }), { folders: { '/a/b': 'make' } });
  assert.deepEqual(cleanTaskIcons({}), {});
});

test('merge: user entries override defaults per key; a broken value falls back', () => {
  const m = mergeTaskIcons({ library: { make: { title: 'Make.com', symbol: 'gearshape' }, custom: { title: 'C', symbol: 'star' } } });
  assert.equal(m.library.make.title, 'Make.com');
  assert.ok(m.library.custom && m.library.fillout);
  assert.deepEqual(m.folders, defaultTaskIcons().folders);
  assert.deepEqual(mergeTaskIcons({ mode: 'nope' }), defaultTaskIcons());
});

test('merge: removed defaults stay out; a bad removed falls back to the defaults', () => {
  const m = mergeTaskIcons({ removed: ['zite', 'not-a-default'], library: { custom: { title: 'C', symbol: 'star' } } });
  assert.equal(m.library.zite, undefined);
  assert.ok(m.library.custom && m.library['zite-mark']);
  for (const removed of ['zite', [1], ['Bad Key'], { zite: true }, null]) {
    assert.deepEqual(mergeTaskIcons({ mode: 'folder', removed }), defaultTaskIcons(), `removed: ${JSON.stringify(removed)}`);
  }
  const [worker, magpie] = EVENT_INBOX_FOLDERS;
  const f = mergeTaskIcons({ removedFolders: [magpie, '/not/a/default'], folders: { '/w': 'make' } });
  assert.deepEqual(f.folders, { [worker]: 'event-inbox', '/w': 'make' });
  for (const removedFolders of [magpie, [1], [''], { [magpie]: true }, null]) {
    assert.deepEqual(mergeTaskIcons({ mode: 'folder', removedFolders }), defaultTaskIcons(), `removedFolders: ${JSON.stringify(removedFolders)}`);
  }
});

test('save keeps only what differs from the defaults, and reads back what was saved', () => {
  const h = home({ port: 8797, defaults: { cwd: '/x' } });
  const whole = defaultTaskIcons();
  whole.mode = 'folder';
  whole.library.make = { title: 'Make.com', symbol: 'gearshape' };
  whole.library.custom = { title: 'Custom', symbol: 'star' };
  delete whole.library['zite-mark'];
  const kept = {
    mode: 'folder',
    library: { make: { title: 'Make.com', symbol: 'gearshape' }, custom: { title: 'Custom', symbol: 'star' } },
    removed: ['zite-mark'],
  };
  assert.deepEqual(saveTaskIcons(h, whole), whole);
  assert.deepEqual(stored(h), kept);
  const raw = JSON.parse(fs.readFileSync(path.join(h, 'runner.json'), 'utf8'));
  assert.equal(raw.port, 8797, 'other runner.json keys are kept');
  assert.deepEqual(getTaskIcons(h), whole);
  // The panel saves what it shows: the same settings keep the same stored form.
  saveTaskIcons(h, getTaskIcons(h));
  assert.deepEqual(stored(h), kept);
  // Folders are kept key by key, like the library, and a default folder left
  // out stays out; the fallback is kept only when it differs.
  const [worker, magpie] = EVENT_INBOX_FOLDERS;
  saveTaskIcons(h, { ...defaultTaskIcons(), folderFallback: 'folder', folders: { [worker]: 'event-inbox', '/w/': 'make' } });
  assert.deepEqual(stored(h), { folderFallback: 'folder', folders: { '/w': 'make' }, removedFolders: [magpie] });
  assert.deepEqual(getTaskIcons(h).folders, { [worker]: 'event-inbox', '/w': 'make' });
  saveTaskIcons(h, { ...defaultTaskIcons(), folders: { [worker]: 'make', [magpie]: 'event-inbox' } });
  assert.deepEqual(stored(h), { folders: { [worker]: 'make' } });
  saveTaskIcons(h, { ...defaultTaskIcons(), folders: {} });
  assert.deepEqual(stored(h), { removedFolders: [worker, magpie] });
  assert.deepEqual(getTaskIcons(h).folders, {});
  // The defaults themselves keep nothing, so later changes to them come through.
  saveTaskIcons(h, defaultTaskIcons());
  assert.deepEqual(stored(h), {});
  assert.deepEqual(getTaskIcons(h), defaultTaskIcons());
});

test('save without a library or folders removes nothing; an empty library removes every default', () => {
  const h = home({});
  saveTaskIcons(h, { mode: 'folder' });
  assert.deepEqual(stored(h), { mode: 'folder' });
  assert.deepEqual(getTaskIcons(h).library, defaultTaskIcons().library);
  assert.deepEqual(getTaskIcons(h).folders, defaultTaskIcons().folders);
  saveTaskIcons(h, { library: {} });
  assert.deepEqual(stored(h), { removed: Object.keys(defaultTaskIcons().library) });
  assert.deepEqual(getTaskIcons(h).library, {});
});

// Harry's runner.json from before only the differences were kept: the whole
// library, the main keys pointing at his own copies of the full icons.
function wholeCopy(): TaskIcons {
  const full = (f: string) => `/Users/someone/Library/Application Support/Threadbear/hwt-icons/full/${f}`;
  const lib: TaskIcons['library'] = { 'event-inbox': { title: 'Event Inbox', symbol: 'tray.full' } };
  const marks: [string, string, string, Record<string, string>][] = [
    ['fillout', 'Fillout', 'fillout.png', { picture: 'fillout.png' }],
    ['make', 'Make', 'make.png', { picture: 'make.png' }],
    ['n8n', 'n8n', 'n8n.png', { picture: 'n8n.png' }],
    ['airtable', 'Airtable', 'airtable.png', { picture: 'airtable.png' }],
    ['zite', 'Zite', 'zite.svg', { symbol: 'square.stack.3d.up' }],
    ['splose', 'Splose', 'splose.png', { symbol: 'cross.case' }],
    ['stripe', 'Stripe', 'stripe.png', { picture: 'stripe.png' }],
    ['missive', 'Missive', 'missive.png', { symbol: 'envelope.badge' }],
    ['gmail', 'Gmail', 'gmail.png', { picture: 'gmail.png' }],
    ['slack', 'Slack', 'slack.png', { picture: 'slack.png' }],
    ['aircall', 'Aircall', 'aircall.png', { symbol: 'phone' }],
    ['whatsapp', 'WhatsApp', 'whatsapp.png', { picture: 'whatsapp.png' }],
    ['calendar', 'Booking / Calendar', 'calendar.png', { picture: 'googlecalendar.svg' }],
    ['github', 'GitHub', 'github.png', { picture: 'github.png' }],
    ['executor', 'Executor', 'executor.png', { symbol: 'bolt.horizontal' }],
  ];
  for (const [key, title, file, mark] of marks) {
    lib[key] = { title, picture: full(file) };
    lib[`${key}-mark`] = { title: `${title} (mark)`, ...mark };
  }
  lib.folder = { title: 'Folder', symbol: 'folder' };
  return { mode: 'task', folderFallback: '', folders: { '/home/harry/event-inbox-worker': 'event-inbox' }, library: lib };
}

test('a whole copy saved before keeps its library, gains the Magpie folder, and saves back to its differences', () => {
  const copy = wholeCopy();
  assert.equal(Object.keys(copy.library).length, 32);
  // It names every default key, so the defaults under its library change
  // nothing; its folders, from before Magpie's, gain that worker's.
  const now = { ...copy, folders: defaultTaskIcons().folders };
  assert.deepEqual(mergeTaskIcons(copy), now);
  const h = home({ hwt: { icons: copy } });
  assert.deepEqual(getTaskIcons(h), now);
  saveTaskIcons(h, getTaskIcons(h));
  const s = stored(h);
  assert.equal(s.removed, undefined);
  assert.equal(s.removedFolders, undefined);
  assert.equal(s.mode, undefined);
  assert.equal(s.folderFallback, undefined);
  assert.equal(s.folders, undefined);
  assert.deepEqual(Object.keys(s.library as object).sort(), ['aircall', 'airtable', 'calendar', 'executor', 'fillout', 'github', 'gmail', 'make', 'missive', 'n8n', 'slack', 'splose', 'stripe', 'whatsapp', 'zite']);
  assert.deepEqual(getTaskIcons(h), now);
});

function fakeRunner() {
  const rec: { id: string; startedBy?: ThreadStartedBy } = { id: 't1' };
  let dirty = 0;
  const st = { rec };
  const r: IconRunner = {
    threads: new Map([['t1', st]]),
    markDirty: () => { dirty++; },
    summary: () => ({ id: rec.id, startedBy: rec.startedBy } as unknown as ThreadSummary),
  };
  return { r, rec, dirty: () => dirty };
}

test('setThreadTaskIcon updates startedBy, marks dirty, and refuses bad ids/keys', () => {
  const f = fakeRunner();
  const out = setThreadTaskIcon(f.r, 't1', 'fillout');
  assert.equal(out.thread.startedBy?.icon, 'hwt:fillout');
  assert.equal(f.dirty(), 1);
  setThreadTaskIcon(f.r, 't1', 'make');
  assert.equal(f.rec.startedBy?.icon, 'hwt:make');
  setThreadTaskIcon(f.r, 't1', '');
  assert.equal(f.rec.startedBy, undefined, 'no byline left where there was none');
  assert.throws(() => setThreadTaskIcon(f.r, 'nope', 'make'));
  assert.throws(() => setThreadTaskIcon(f.r, 't1', 'Bad Key'));
});

test('RPC methods: get with the defaults, save broadcasts, threadIcon.set', () => {
  const h = home({});
  const f = fakeRunner();
  const sent: { method: string; params: unknown }[] = [];
  const m = hwtTaskIconMethods({ home: h, runner: f.r, publish: (n) => sent.push(n) });
  type Got = { icons: TaskIcons; defaults: TaskIcons };
  const got = m['hwt.icons.get']({}) as Got;
  assert.equal(got.icons.mode, 'task');
  assert.deepEqual(got.defaults, defaultTaskIcons());
  const saved = m['hwt.icons.save']({ icons: { mode: 'folder' } }) as { icons: TaskIcons };
  assert.equal(saved.icons.mode, 'folder');
  assert.deepEqual(sent, [{ method: 'hwt.icons.updated', params: { icons: saved.icons } }]);
  const after = m['hwt.icons.get']({}) as Got;
  assert.equal(after.icons.mode, 'folder');
  assert.deepEqual(after.defaults, defaultTaskIcons(), 'the defaults are the code, not what was saved');
  m['hwt.threadIcon.set']({ threadId: 't1', key: 'make' });
  assert.equal(f.rec.startedBy?.icon, 'hwt:make');
  assert.throws(() => m['hwt.threadIcon.set']({ threadId: 't1' }));
});

// ---- what a thread's own key may do with them ------------------------------
// runner/src/rpc-gate.ts has two hwt lines: hwt.icons.get is open to every
// thread (kept off Mike's GATED_READS, which rpc-gate.test.ts pins exactly),
// and a thread may set its own task icon whatever its access. The rest of the
// icon calls go through Mike's rules: Full access, nothing for a thread an
// email holds back, and only reads for one the runner can't place. Asked of
// the gate itself with made-up threads, as rpc-gate.test.ts does; the CLI
// tests (hwt-task-icons-cli.test.ts) go through a real server and tb.

type GateThread = { title: string; permissionMode?: PermissionMode; live?: PermissionMode; outside?: { source: string } };
const MODES = ['full', 'auto', 'ask', 'plan'] as const;
const LIMITED = ['auto', 'ask', 'plan'] as const;
const MODE_NAME: Record<PermissionMode, string> = { full: 'Full access', auto: 'Auto', ask: 'Ask before edits', plan: 'Plan first' };
const ME: Record<PermissionMode, string> = { full: 'caller-full-0001', auto: 'caller-auto-0001', ask: 'caller-ask-00001', plan: 'caller-plan-0001' };
const THEM: Record<PermissionMode, string> = { full: 'target-full-0002', auto: 'target-auto-0002', ask: 'target-ask-00002', plan: 'target-plan-0002' };
// Saved as Ask, its running turn still on Full.
const LOWERED = 'caller-lowered-0003';
// Held back by an email, on Full access and on Ask.
const HELD = 'caller-held-0004';
const HELD_ASK = 'caller-held-ask-0005';
// One nobody has here: deleted, or another runner's.
const GONE = 'elsewhere-thread-0006';
// Ones a draining runner still has: held back by an email, and not.
const KEPT_HELD = 'kept-held-0007';
const KEPT = 'kept-thread-0008';

function iconGate(): CallerGate {
  const all: Record<string, GateThread> = {
    [LOWERED]: { title: 'Lowered', permissionMode: 'ask', live: 'full' },
    [HELD]: { title: 'Held', permissionMode: 'full', outside: { source: 'email' } },
    [HELD_ASK]: { title: 'Held on Ask', permissionMode: 'ask', outside: { source: 'email' } },
  };
  for (const m of MODES) {
    all[ME[m]] = { title: `Caller ${m}`, permissionMode: m };
    all[THEM[m]] = { title: `Target ${m}`, permissionMode: m };
  }
  const kept = [
    { id: KEPT_HELD, title: 'Mail triage', permissionMode: 'auto' as const, outside: { source: 'email' } },
    { id: KEPT, title: 'Kept', permissionMode: 'auto' as const },
  ];
  const remote: NonNullable<CallerGateDeps['remote']> = {
    owns: (id) => kept.some((k) => k.id === id),
    authorityMode: () => 'auto',
    summaries: () => kept,
  };
  return new CallerGate({
    runner: {
      has: (id) => Object.hasOwn(all, id),
      get: (id) => all[id]!,
      accessOf: (id) => all[id]!.live ?? all[id]!.permissionMode ?? 'full',
    },
    remote,
  });
}

// The refusal a call got: always the not-allowed code.
function gateRefusal(call: () => unknown, what: string): string {
  try {
    call();
  } catch (e) {
    if (!(e instanceof RpcError)) throw e;
    assert.equal(e.code, ErrorCode.notAllowed, what);
    return e.message;
  }
  return assert.fail(`${what} was let through`);
}

test('gate: every thread reads the icon settings, held back by an email or not, and hwt.icons.get stays off Mike\'s pinned reads', () => {
  const gate = iconGate();
  assert.equal(GATED_READS.has('hwt.icons.get'), false, "rpc-gate.test.ts pins Mike's list exactly: our read has its own line");
  for (const caller of [...Object.values(ME), LOWERED, HELD, HELD_ASK, GONE, KEPT_HELD, KEPT]) {
    assert.deepEqual(gate.check(caller, 'hwt.icons.get', {}), {}, caller);
  }
});

test('gate: saving the icon settings takes Full access, never a held thread, and nothing from one the runner can\'t place', () => {
  const gate = iconGate();
  const icons = { mode: 'folder' };
  assert.deepEqual(gate.check(ME.full, 'hwt.icons.save', { icons }), { icons }, 'Full access saves them as asked');
  for (const m of LIMITED) {
    const message = gateRefusal(() => gate.check(ME[m], 'hwt.icons.save', { icons }), m);
    assert.ok(message.startsWith(`This thread is on ${MODE_NAME[m]}, so calling hwt.icons.save needs the user's OK.`), message);
    assert.match(message, /Ask them to do it in the app/);
  }
  // Saved as Ask, though its turn still runs on Full.
  assert.match(gateRefusal(() => gate.check(LOWERED, 'hwt.icons.save', { icons }), 'lowered'), /^This thread is on Ask before edits/);
  for (const held of [HELD, HELD_ASK, KEPT_HELD]) assert.equal(gateRefusal(() => gate.check(held, 'hwt.icons.save', { icons }), held), OUTSIDE_KEY_REFUSED);
  assert.match(gateRefusal(() => gate.check(GONE, 'hwt.icons.save', { icons }), 'gone'), /isn't one the runner knows now, so it can only read/);
  assert.match(gateRefusal(() => gate.check(KEPT, 'hwt.icons.save', { icons }), 'kept'), /^This thread is on Auto, so calling hwt\.icons\.save/);
});

test("gate: a thread sets its own task icon at any access; another thread's takes Full", () => {
  const gate = iconGate();
  for (const m of MODES) {
    assert.deepEqual(gate.check(ME[m], 'hwt.threadIcon.set', { threadId: ME[m], key: 'make' }), { threadId: ME[m], key: 'make' }, `${m}: its own`);
    assert.deepEqual(gate.check(ME[m], 'hwt.threadIcon.set', { threadId: ME[m], key: '' }), { threadId: ME[m], key: '' }, `${m}: clearing its own`);
  }
  for (const target of Object.values(THEM)) assert.deepEqual(gate.check(ME.full, 'hwt.threadIcon.set', { threadId: target, key: 'n8n' }), { threadId: target, key: 'n8n' });
  for (const m of LIMITED) {
    for (const target of [THEM.ask, THEM.full, ME.full]) {
      const message = gateRefusal(() => gate.check(ME[m], 'hwt.threadIcon.set', { threadId: target, key: 'n8n' }), `${m} -> ${target}`);
      assert.ok(message.startsWith(`This thread is on ${MODE_NAME[m]}, so calling hwt.threadIcon.set needs the user's OK.`), message);
    }
    // A call naming no thread isn't its own.
    gateRefusal(() => gate.check(ME[m], 'hwt.threadIcon.set', { key: 'n8n' }), `${m} with no threadId`);
  }
  // Lowered mid-turn: by its saved mode, so its own and no other.
  assert.deepEqual(gate.check(LOWERED, 'hwt.threadIcon.set', { threadId: LOWERED, key: 'make' }), { threadId: LOWERED, key: 'make' });
  assert.match(gateRefusal(() => gate.check(LOWERED, 'hwt.threadIcon.set', { threadId: THEM.ask, key: 'make' }), 'lowered'), /^This thread is on Ask before edits/);
});

test('gate: a thread an email holds back sets no task icon, not even its own', () => {
  const gate = iconGate();
  for (const held of [HELD, HELD_ASK, KEPT_HELD]) {
    for (const threadId of [held, THEM.ask]) {
      assert.equal(gateRefusal(() => gate.check(held, 'hwt.threadIcon.set', { threadId, key: 'make' }), `${held} -> ${threadId}`), OUTSIDE_KEY_REFUSED);
    }
  }
});

test("gate: a thread this runner can't set an icon on gets nowhere, through the gate or past it", () => {
  const gate = iconGate();
  const h = home({});
  const f = fakeRunner();
  const m = hwtTaskIconMethods({ home: h, runner: f.r, publish: () => {} });
  // Another thread's: only reads for a thread the runner can't place.
  assert.match(gateRefusal(() => gate.check(GONE, 'hwt.threadIcon.set', { threadId: 't1', key: 'make' }), 'gone'), /can only read/);
  // Its own passes the gate (the own-icon line comes before that check), and
  // the runner then has no such thread, so nothing changes anywhere.
  for (const caller of [GONE, KEPT]) {
    const p = gate.check(caller, 'hwt.threadIcon.set', { threadId: caller, key: 'make' });
    assert.throws(() => m['hwt.threadIcon.set'](p), (e: unknown) => e instanceof RpcError && e.code === ErrorCode.threadNotFound && /Set its icon on the runner that has it/.test(e.message), caller);
  }
  assert.equal(f.rec.startedBy, undefined);
  assert.equal(f.dirty(), 0);
});

test('gate: a thread it starts keeps the task icon its tb new gave it, at any access', () => {
  // tb new --task-icon (task-icons-cli.ts withTaskIcon) puts the key on
  // startedBy.icon. The gate rewrites who started a thread, and must keep it.
  const gate = iconGate();
  for (const m of MODES) {
    const tool = gate.check(ME[m], 'threads.create', { text: 'x', startedBy: { kind: 'tool', label: 'Event Inbox', icon: 'hwt:make', why: 'From the router' } });
    assert.deepEqual(tool.startedBy, { kind: 'tool', label: 'Event Inbox', icon: 'hwt:make', why: 'From the router', threadId: ME[m] }, m);
    const own = gate.check(ME[m], 'threads.create', { text: 'x', startedBy: withTaskIcon({ kind: 'thread', label: 'Agent', threadId: ME[m] }, 'fillout') });
    assert.deepEqual(own.startedBy, { kind: 'thread', label: 'Agent', threadId: ME[m], icon: 'hwt:fillout' }, m);
    assert.equal(taskIconKey(own.startedBy as ThreadStartedBy), 'fillout');
  }
});
