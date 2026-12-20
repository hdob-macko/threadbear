// hwt: task icons (src/hwt/task-icons.ts, docs/hwt-task-icons.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cleanTaskIcons, defaultTaskIcons, getTaskIcons, hwtTaskIconMethods, mergeTaskIcons,
  saveTaskIcons, setThreadTaskIcon, taskIconKey, withTaskIcon, EVENT_INBOX_FOLDERS, type IconRunner,
} from '../../src/hwt/task-icons.ts';
import type { ThreadStartedBy, ThreadSummary } from '../../src/protocol.ts';

const ROOT = path.resolve(import.meta.dirname, '../../..');

function home(json: unknown = {}): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hwt-icons-'));
  fs.writeFileSync(path.join(d, 'runner.json'), JSON.stringify(json));
  return d;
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
  // An SF Symbol someone else set is left alone when clearing.
  const sym: ThreadStartedBy = { kind: 'tool', label: 'GitHub', icon: 'wrench' };
  assert.equal(taskIconKey(sym), undefined);
  assert.deepEqual(withTaskIcon(sym, ''), sym);
});

test('cleanTaskIcons rejects bad input', () => {
  assert.throws(() => cleanTaskIcons({ mode: 'x' }));
  assert.throws(() => cleanTaskIcons({ library: { 'Bad Key': { title: 'x', symbol: 'a' } } }));
  assert.throws(() => cleanTaskIcons({ library: { ok: { title: 'x' } } }));
  assert.throws(() => cleanTaskIcons({ folderFallback: 'BAD!' }));
  assert.deepEqual(cleanTaskIcons({ folders: { '/a/b/': 'make' } }).folders, { '/a/b': 'make' });
});

test('merge: user entries override defaults per key; a broken value falls back', () => {
  const m = mergeTaskIcons({ library: { make: { title: 'Make.com', symbol: 'gearshape' }, custom: { title: 'C', symbol: 'star' } } });
  assert.equal(m.library.make.title, 'Make.com');
  assert.ok(m.library.custom && m.library.fillout);
  assert.deepEqual(m.folders, defaultTaskIcons().folders);
  assert.deepEqual(mergeTaskIcons({ mode: 'nope' }), defaultTaskIcons());
});

test('save and get round-trip through runner.json, keeping other keys', () => {
  const h = home({ port: 8797, defaults: { cwd: '/x' } });
  saveTaskIcons(h, { mode: 'folder', folderFallback: 'folder', folders: { '/w': 'make' }, library: { make: { title: 'M', symbol: 'gear' } } });
  const raw = JSON.parse(fs.readFileSync(path.join(h, 'runner.json'), 'utf8'));
  assert.equal(raw.port, 8797);
  assert.equal(raw.hwt.icons.mode, 'folder');
  const g = getTaskIcons(h);
  assert.equal(g.mode, 'folder');
  assert.deepEqual(g.folders, { '/w': 'make' });
  assert.equal(g.library.make.title, 'M');
  assert.ok(g.library.fillout, 'defaults still there for keys not saved');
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
  assert.equal(f.rec.startedBy?.icon, undefined);
  assert.throws(() => setThreadTaskIcon(f.r, 'nope', 'make'));
  assert.throws(() => setThreadTaskIcon(f.r, 't1', 'Bad Key'));
});

test('RPC methods: get, save broadcasts, threadIcon.set', () => {
  const h = home({});
  const f = fakeRunner();
  const sent: { method: string }[] = [];
  const m = hwtTaskIconMethods({ home: h, runner: f.r, publish: (n) => sent.push(n) });
  assert.equal((m['hwt.icons.get']({}) as { icons: { mode: string } }).icons.mode, 'task');
  m['hwt.icons.save']({ icons: { mode: 'task', folders: {}, library: {} } });
  assert.equal(sent[0].method, 'hwt.icons.updated');
  m['hwt.threadIcon.set']({ threadId: 't1', key: 'make' });
  assert.equal(f.rec.startedBy?.icon, 'hwt:make');
  assert.throws(() => m['hwt.threadIcon.set']({ threadId: 't1' }));
});
