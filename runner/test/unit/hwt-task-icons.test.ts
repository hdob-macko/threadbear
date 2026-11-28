// hwt: task icons (src/hwt/task-icons.ts, docs/hwt-task-icons.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cleanTaskIcons, defaultTaskIcons, getTaskIcons, guessIconKey, hwtTaskIconMethods, mergeTaskIcons,
  resolveIconKey, saveTaskIcons, setThreadTaskIcon, taskIconKey, withTaskIcon, EVENT_INBOX_FOLDER, type IconRunner,
} from '../../src/hwt/task-icons.ts';
import type { ThreadStartedBy, ThreadSummary } from '../../src/protocol.ts';

function home(json: unknown = {}): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hwt-icons-'));
  fs.writeFileSync(path.join(d, 'runner.json'), JSON.stringify(json));
  return d;
}

test('defaults: Event Inbox folder maps to event-inbox, task mode', () => {
  const d = defaultTaskIcons();
  assert.equal(d.mode, 'task');
  assert.equal(d.folders[EVENT_INBOX_FOLDER], 'event-inbox');
  assert.ok(d.library.fillout && d.library.make && d.library['event-inbox']);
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

test('resolveIconKey: task, then folder, then fallback; projects keep their tile', () => {
  const i = defaultTaskIcons();
  const inbox = EVENT_INBOX_FOLDER;
  assert.equal(resolveIconKey(i, { startedBy: { kind: 'tool', label: 'T', icon: 'hwt:fillout' }, cwd: inbox }), 'fillout');
  assert.equal(resolveIconKey(i, { cwd: inbox + '/sub' }), 'event-inbox');
  assert.equal(resolveIconKey(i, { cwd: '/Users/x/Projects' }), undefined);
  assert.equal(resolveIconKey({ ...i, folderFallback: 'folder' }, { cwd: '/Users/x/Projects' }), 'folder');
  assert.equal(resolveIconKey({ ...i, folderFallback: 'folder' }, { cwd: '/Users/x/Projects', inProject: true }), undefined);
  assert.equal(resolveIconKey({ ...i, mode: 'folder' }, { startedBy: { kind: 'tool', label: 'T', icon: 'hwt:make' }, cwd: inbox }), 'event-inbox');
  // Unknown key falls through to the folder.
  assert.equal(resolveIconKey(i, { startedBy: { kind: 'tool', label: 'T', icon: 'hwt:nope' }, cwd: inbox }), 'event-inbox');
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
  assert.equal(m.folders[EVENT_INBOX_FOLDER], 'event-inbox');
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

test('guessIconKey from an Event Inbox item', () => {
  assert.equal(guessIconKey('fillout', 'A patient: error on the 07 Book F2F Appointment form'), 'fillout');
  assert.equal(guessIconKey('make', '"Create Patient" has new incomplete executions'), 'make');
  assert.equal(guessIconKey('slack-errors', 'GHC #fu-error: Follow-up appointment not created'), 'calendar');
  assert.equal(guessIconKey('missive', 'IT issue · Missive'), 'missive');
  assert.equal(guessIconKey('gmail', 'Email from someone'), 'gmail');
  assert.equal(guessIconKey('aside', 'something'), 'event-inbox');
});
