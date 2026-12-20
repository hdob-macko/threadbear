// Replies from a thread the main Mac started on another runner go back to
// the thread that started it (src/far-reports.ts): on 20 Nov a thread on
// the Pixel (a runner key) couldn't send_message its report to the M5
// thread that started it, and it never arrived.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { FarReports, farReportText, replyOf, turnsOf, ROWS, type FarRow, type MessagedWatch } from '../../src/far-reports.ts';
import { HWT_NOT_HELD } from '../../src/hwt/not-held.ts';
import { AGENT_MESSAGE_PREFIX, sentByAgent } from '../../src/protocol.ts';
import { senderPrefix } from '../../src/runner/nested.ts';
import { holdOfNote, OUTSIDE_LIFTED, OUTSIDE_LIFTED_BY_MODE, outsideNote } from '../../src/runner/outside.ts';
import { tmpDir } from '../helpers/tmp.ts';

const START = Date.parse('2026-11-20T10:00:00Z');
const MIN = 60_000;

// A far thread's rows for one turn, as the backend keeps them.
function turn(n: number, texts: string[], opts: { tools?: boolean; summary?: string } = {}): FarRow[] {
  const t = `t${n}`;
  const base = n * 100;
  return [
    { seq: base, role: 'user', text: 'go', turn: t },
    ...(opts.tools ? [{ seq: base + 1, role: 'assistant', text: 'Looking.', turn: t }, { seq: base + 2, role: 'tool', text: 'Ran tests', toolKind: 'command', turn: t }] : []),
    ...texts.map((text, i) => ({ seq: base + 10 + i, role: 'assistant', text, turn: t })),
    ...(opts.summary ? [{ seq: base + 40, role: 'tool', text: 'threadbear: end_turn', toolKind: 'mcp', turn: t }, { seq: base + 41, role: 'assistant', text: opts.summary, summary: true, turn: t }] : []),
  ];
}

function fake(dir = tmpDir('far-reports')) {
  const sent: { to: string; text: string; outside?: string }[] = [];
  const s = {
    row: { status: 'running', lastActivityAt: '2026-11-20T10:00:00Z', title: 'Check the "update"] (now)' } as { status: string; lastActivityAt?: string; title?: string } | null,
    rows: [] as FarRow[],
    here: new Set(['starter1']),
    active: true,
    now: START,
    rowReads: 0,
    failDeliver: false,
    page: 200,
    pagesRead: 0,
    goneBefore: 0,
    // How many rows the newest page holds (the backend's: ROWS).
    newest: Infinity,
    warnings: [] as string[],
    // Run once as the newest page is read (another send meanwhile), then cleared.
    duringRows: undefined as (() => Promise<unknown>) | undefined,
    failRows: false,
  };
  const make = () =>
    new FarReports({
      file: path.join(dir, 'far-reports.json'),
      row: async () => {
        s.rowReads++;
        return s.row;
      },
      // The newest page has no notes, as the backend's (relay.ts, notes).
      rows: async () => {
        if (s.failRows) throw new Error('backend down');
        const page = s.rows.filter((r) => r.role !== 'note').slice(-s.newest);
        const during = s.duringRows;
        s.duringRows = undefined;
        await during?.();
        return page;
      },
      rowsAfter: async (_id, after) => {
        s.pagesRead++;
        // Rows the backend let go between the two reads.
        const rest = s.rows.filter((r) => r.seq > after && r.seq >= s.goneBefore).sort((a, b) => a.seq - b.seq);
        return { rows: rest.slice(0, s.page), hasMore: rest.length > s.page };
      },
      self: () => 'm5',
      runnerName: (id) => (id === 'cloud' ? 'Cloud box' : undefined),
      has: (id) => s.here.has(id),
      deliver: (to, text, _ceiling, outside) => {
        if (s.failDeliver) throw new Error('busy');
        sent.push({ to, text, ...(outside ? { outside } : {}) });
      },
      active: () => s.active,
      log: { warn: (msg) => void s.warnings.push(msg) },
      now: () => s.now,
    });
  const set = (status: string, at: string, rows: FarRow[]) => {
    s.row = { ...s.row!, status, lastActivityAt: at };
    s.rows = rows;
  };
  return { make, sent, s, set, tick: async (fr: FarReports, ms = 15_000) => ((s.now += ms), fr.tick()) };
}

test("each ended turn's reply goes to the starter once, after a second look finds it settled", async () => {
  const f = fake();
  const fr = f.make();
  fr.add({ threadId: 'fa01aaaa-0000', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  f.set('running', '2026-11-20T10:00:00Z', turn(1, [], { tools: true }));
  await f.tick(fr);
  assert.equal(f.sent.length, 0, 'nothing while it works');
  // The row says it stopped before its last reply has reached the backend.
  f.set('idle', '2026-11-20T10:01:00Z', turn(1, [], { tools: true }));
  await f.tick(fr);
  f.s.rows = turn(1, ['Pixel is on cd605515e now.'], { tools: true, summary: '- On cd605515e' });
  await f.tick(fr);
  assert.equal(f.sent.length, 0, 'the turn changed since the first look, so it waits another');
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0]!.to, 'starter1');
  assert.ok(sentByAgent(f.sent[0]!.text), "it reads as an agent's message, not Mike's");
  // The header ends as the app and nested.ts expect, whatever the title holds.
  assert.equal(f.sent[0]!.text.split('\n')[0], `${AGENT_MESSAGE_PREFIX}"Check the update now" (fa01aaaa)]`);
  assert.equal(senderPrefix(f.sent[0]!.text), 'fa01aaaa');
  assert.match(f.sent[0]!.text, /From Pixel, where this thread started it/);
  assert.match(f.sent[0]!.text, /\n\nPixel is on cd605515e now\.$/, 'the report, not end_turn\'s summary of it');
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
  // Two turns end between looks: both go, in order, the same words too.
  f.set('running', '2026-11-20T10:05:00Z', [...f.s.rows, ...turn(2, ['Same.'])]);
  await f.tick(fr);
  f.set('idle', '2026-11-20T10:07:00Z', [...f.s.rows, ...turn(3, ['Same.'])]);
  await f.tick(fr);
  assert.equal(f.sent.length, 2, 'the turn another followed goes at once');
  await f.tick(fr);
  assert.equal(f.sent.length, 3);
  assert.match(f.sent[2]!.text, /Same\.$/);
});

test('an email that reaches the thread there after it started holds back what it passes on, until Mike writes there', async () => {
  const f = fake();
  const fr = f.make();
  fr.add({ threadId: 'fa01aaaa-0000', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  const note = (seq: number, text: string): FarRow => ({ seq, role: 'note', text });
  const lifted = (seq: number) => note(seq, "You've written here, so its agent is back to your settings.");
  f.set('idle', '2026-11-20T10:01:00Z', [...turn(1, ['Done.']), ...turn(2, ['Read the email.']), note(205, 'An email started this, so until you next write here its agent asks you before sending anything.')]);
  await f.tick(fr);
  await f.tick(fr);
  assert.deepEqual(f.sent.map((x) => x.outside), [undefined, 'email'], 'the turn before the email goes as before');
  // Mike wrote there: the reply to his message goes as before.
  f.set('idle', '2026-11-20T10:05:00Z', [...f.s.rows, ...turn(3, ['Back to it.']), note(305, "You've written here, so its agent is back to your settings.")]);
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 3);
  assert.equal(f.sent[2]!.outside, undefined);
  // A mark long off the newest page still counts: the notes are read on
  // from where the last look got to, and kept.
  f.s.page = 3;
  f.set('idle', '2026-11-20T10:09:00Z', [...f.s.rows, ...turn(4, ['One.', 'Two.', 'Three.', 'Four.']), note(405, 'An email started this, so until you next write here its agent works read-only.'), ...turn(5, ['Later.'])]);
  await f.tick(fr);
  await f.tick(fr);
  assert.deepEqual(f.sent.slice(3).map((x) => x.outside), ['email', 'email']);
  // An email's turn Mike wrote after, before it was passed on: still held
  // back, as what it said came before he wrote (Gemini's review).
  f.set('idle', '2026-11-20T10:12:00Z', [...f.s.rows, ...turn(6, ['Six.']), lifted(605), ...turn(7, ['Seven.']), note(705, 'An email started this, so until you next write here its agent works read-only.'), ...turn(8, ['Eight.']), lifted(805)]);
  await f.tick(fr);
  await f.tick(fr);
  assert.deepEqual(f.sent.slice(5).map((x) => x.outside), [undefined, 'email', undefined]);
  // More than a look can read: held back until it has.
  const g = fake();
  const gr = g.make();
  gr.add({ threadId: 'fa02aaaa-0000', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  g.s.page = 1;
  g.set('idle', '2026-11-20T10:01:00Z', [...turn(1, Array.from({ length: 20 }, (_, i) => `Line ${i}.`))]);
  await g.tick(gr);
  await g.tick(gr);
  assert.equal(g.sent[0]?.outside, 'outside', 'held back while unread');
  // Rows the backend let go since the last look may have held a mark: held
  // back from there until a lift.
  const e = fake();
  const er = e.make();
  er.add({ threadId: 'fa03aaaa-0000', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  e.set('idle', '2026-11-20T10:01:00Z', turn(1, ['One.']));
  await e.tick(er);
  await e.tick(er);
  assert.equal(e.sent[0]?.outside, undefined);
  // Turns the runner started there (a schedule, a wake), not Mike.
  const byRunner = (n: number, text: string): FarRow[] => turn(n, [text]).map((r) => (r.role === 'user' ? { ...r, origin: 'runner' } : r));
  e.set('idle', '2026-11-20T10:03:00Z', [...byRunner(3, 'Three.'), ...byRunner(4, 'Four.')]);
  await e.tick(er);
  await e.tick(er);
  assert.deepEqual(e.sent.slice(1).map((x) => x.outside), ['outside', 'outside']);
  // Another runner's note isn't Mike's.
  e.set('idle', '2026-11-20T10:05:00Z', [...e.s.rows, { seq: 450, role: 'user', text: 'The runner restarted.', origin: 'runner', turn: 't4b' }, { seq: 460, role: 'assistant', text: 'Still here.', turn: 't4b' }]);
  await e.tick(er);
  await e.tick(er);
  assert.equal(e.sent.at(-1)?.outside, 'outside');
  // Mike's message there ends it, as it would a hold.
  e.set('idle', '2026-11-20T10:07:00Z', [...e.s.rows, ...turn(5, ['Five.'])]);
  await e.tick(er);
  await e.tick(er);
  assert.equal(e.sent.at(-1)?.outside, undefined, 'until Mike writes there');
  // Let go between reading a reply and reading the notes: that reply too.
  e.s.goneBefore = 700;
  e.set('idle', '2026-11-20T10:09:00Z', [...e.s.rows, ...byRunner(6, 'Six.')]);
  await e.tick(er);
  await e.tick(er);
  assert.equal(e.sent.at(-1)?.outside, 'outside', 'the reply read before its rows went');
  // A new watch whose first rows went before its first look.
  const n = fake();
  const nr = n.make();
  nr.add({ threadId: 'fa04aaaa-0000', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  n.set('idle', '2026-11-20T10:01:00Z', byRunner(1, 'One.'));
  await n.tick(nr);
  await n.tick(nr);
  assert.equal(n.sent[0]?.outside, 'outside');
  // Read from the very notes the runner writes.
  for (const provider of ['claude', 'codex'] as const) for (const mode of ['full', 'auto'] as const) assert.equal(holdOfNote(outsideNote('email', provider, mode)), 'email');
  assert.equal(holdOfNote(OUTSIDE_LIFTED), null);
  assert.equal(holdOfNote(OUTSIDE_LIFTED_BY_MODE), null);
  assert.equal(holdOfNote('Resumed session'), undefined);
});

test('a mid-turn Full-access lift keeps that turn held for far-reports, while the next turn starts clear', async () => {
  const f = fake();
  const fr = f.make();
  fr.add({ threadId: 'fa05aaaa-0000', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  // Turn 1: marked by an email.
  const t1 = [
    { seq: 1, role: 'note' as const, text: outsideNote('email', 'claude', 'full'), turn: 't1' },
    { seq: 2, role: 'user' as const, text: 'Email arrived', origin: 'runner', turn: 't1' },
    { seq: 3, role: 'assistant' as const, text: 'First reply.', turn: 't1' },
  ];
  // Turn 2: writes its reply while held, then Mike lifts via Full access mid-turn.
  const t2 = [
    { seq: 4, role: 'user' as const, text: 'Continue', origin: 'runner', turn: 't2' },
    { seq: 5, role: 'assistant' as const, text: 'Pre-lift reply.', turn: 't2' },
    { seq: 6, role: 'note' as const, text: OUTSIDE_LIFTED_BY_MODE, turn: 't2' },
  ];
  f.set('idle', '2026-11-20T10:01:00Z', [...t1, ...t2]);
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[0]?.outside, 'email', 'turn 1 is held');
  assert.equal(f.sent[1]?.outside, 'email', 'turn 2 wrote text before mid-turn lift, so it stays held');
  // Turn 3 starts after the mode-lift, so its report is clear.
  const t3 = [
    { seq: 7, role: 'user' as const, text: 'Fresh work', origin: 'runner', turn: 't3' },
    { seq: 8, role: 'assistant' as const, text: 'Post-lift reply.', turn: 't3' },
  ];
  f.set('idle', '2026-11-20T10:02:00Z', [...t1, ...t2, ...t3]);
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 3);
  assert.equal(f.sent[2]?.outside, undefined, 'turn 3 started after the mode-lift');

  // Even when a long held turn has > 100 rows so the newest page starts after
  // the mid-turn lift note, matching by turn ID keeps that turn's report held.
  const g = fake();
  const gr = g.make();
  gr.add({ threadId: 'fa06aaaa-0000', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  const longTurn = [
    { seq: 1, role: 'note' as const, text: outsideNote('email', 'claude', 'full'), turn: 't1' },
    { seq: 2, role: 'user' as const, text: 'Email arrived', origin: 'runner', turn: 't1' },
    { seq: 3, role: 'note' as const, text: OUTSIDE_LIFTED_BY_MODE, turn: 't1' },
    ...Array.from({ length: 105 }, (_, i) => ({ seq: 4 + i, role: 'tool' as const, text: `step ${i}`, toolKind: 'command', turn: 't1' })),
    { seq: 110, role: 'assistant' as const, text: 'Long turn reply.', turn: 't1' },
  ];
  g.set('idle', '2026-11-20T10:03:00Z', longTurn);
  await g.tick(gr);
  await g.tick(gr);
  assert.equal(g.sent.length, 1);
  assert.equal(g.sent[0]?.outside, 'email', 'long turn stays held even when newest page starts after lift');
});

test('a reply that reached the backend after it was passed on follows', async () => {
  const f = fake();
  const fr = f.make();
  fr.add({ threadId: 'far1', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  f.set('idle', '2026-11-20T10:01:00Z', turn(1, [], { tools: true }));
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0]!.text, /\(Its turn ended with no reply\.\)$/, 'narration before a command is no reply');
  f.s.rows = turn(1, ['The real report.'], { tools: true });
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1]!.text, /again: more of it reached the backend[^]*The real report\.$/);
  await f.tick(fr);
  assert.equal(f.sent.length, 2);
});

test('a reply that fails to go is tried again; none go while inactive', async () => {
  const f = fake();
  const fr = f.make();
  fr.add({ threadId: 'far1', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  f.set('idle', '2026-11-20T10:01:00Z', turn(1, ['Done.']));
  f.s.active = false;
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.s.rowReads, 0);
  f.s.active = true;
  f.s.failDeliver = true;
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 0);
  f.s.failDeliver = false;
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
});

test('kept across a restart, waits for a starter not here yet, and a quiet thread is looked at less often', async () => {
  const f = fake();
  f.make().add({ threadId: 'far1', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  f.s.here.clear();
  f.set('idle', '2026-11-20T10:01:00Z', turn(1, ['Report.']));
  await f.tick(f.make());
  await f.tick(f.make());
  assert.equal(f.sent.length, 0);
  f.s.here.add('starter1');
  await f.tick(f.make());
  await f.tick(f.make());
  assert.equal(f.sent.length, 1);
  await f.tick(f.make());
  assert.equal(f.sent.length, 1, 'a new process sends nothing twice');
  const fr = f.make();
  await f.tick(fr, 31 * MIN);
  const reads = f.s.rowReads;
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.s.rowReads, reads);
  await f.tick(fr, 5 * MIN);
  assert.equal(f.s.rowReads, reads + 1);
  // Its starter deleted: forgotten after a day.
  f.s.here.clear();
  await f.tick(fr, 25 * 60 * MIN);
  assert.deepEqual(fr.watching(), []);
});

test("a thread already watched keeps its starter, and one gone a month is forgotten", async () => {
  const f = fake();
  const fr = f.make();
  fr.add({ threadId: 'far1', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  fr.add({ threadId: 'far1', runnerName: 'Pixel', starter: 'other', by: 'full' });
  f.set('idle', '2026-11-20T10:01:00Z', turn(1, ['Report.']));
  f.s.here.add('other');
  await f.tick(fr);
  await f.tick(fr);
  assert.deepEqual(f.sent.map((s) => s.to), ['starter1']);
  f.s.row = null;
  await f.tick(fr, 31 * 24 * 60 * MIN);
  assert.deepEqual(fr.watching(), []);
});

test('a runner ending turns without end is capped at 40 replies a day', async () => {
  const f = fake();
  const fr = f.make();
  fr.add({ threadId: 'far1', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  const rows: FarRow[] = [];
  for (let n = 1; n <= 45; n++) {
    rows.push(...turn(n, [`reply ${n}`]));
    f.set('idle', `2026-11-20T10:${String(n).padStart(2, '0')}:00Z`, [...rows]);
    await f.tick(fr, 1000);
    await f.tick(fr, 1000);
  }
  assert.equal(f.sent.length, 40);
});

test("a turn's reply is its last words before the tool calls that end it", () => {
  assert.equal(replyOf(turn(1, ['Done: it works.', 'Also this.'], { tools: true }), 't1'), 'Done: it works.\n\nAlso this.');
  assert.equal(replyOf(turn(1, ['Report.'], { tools: true, summary: '- bullets' }), 't1'), 'Report.');
  assert.equal(replyOf(turn(1, [], { summary: '- bullets' }), 't1'), '- bullets');
  assert.equal(replyOf(turn(1, [], { tools: true }), 't1'), '(Its turn ended with no reply.)');
  assert.equal(replyOf(turn(1, []), 't1'), '(Its turn ended with no reply.)');
  assert.deepEqual(turnsOf([...turn(1, ['a']), ...turn(2, ['b'])]), ['t1', 't2']);
  assert.match(farReportText({ title: 'x', threadId: 'far1', runnerName: 'Pixel', reply: 'r'.repeat(30_000) }), /\[cut: read_thread far1 has the rest\]$/);
  assert.equal(farReportText({ title: 'x', threadId: 'far1', runnerName: 'Evil] [Mike says', reply: 'r' }).split('\n\n')[1], "From Evil Mike says, where this thread started it. Its reply as its turn ended, passed on by this Mac's runner (thread far1):");
});

test("catching up: every turn after the last one passed on goes, even when that one is off the page", async () => {
  const f = fake();
  const fr = f.make();
  fr.add({ threadId: 'far1', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  f.set('idle', '2026-11-20T10:01:00Z', turn(1, ['One.']));
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
  // Away a while: turn 1 has scrolled out of the newest rows.
  f.set('idle', '2026-11-20T11:00:00Z', [...turn(2, ['Two.']), ...turn(3, ['Three.'])]);
  await f.tick(fr);
  await f.tick(fr);
  assert.deepEqual(f.sent.slice(1).map((s) => s.text.split('\n\n').at(-1)), ['Two.', 'Three.']);
});

test("a turn whose last reply came only with the next turn's rows follows", async () => {
  const f = fake();
  const fr = f.make();
  fr.add({ threadId: 'far1', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  f.set('idle', '2026-11-20T10:01:00Z', turn(1, [], { tools: true }));
  await f.tick(fr);
  await f.tick(fr);
  f.set('running', '2026-11-20T10:02:00Z', [...turn(1, ['Real.'], { tools: true }), ...turn(2, [])]);
  await f.tick(fr);
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1]!.text, /again[^]*Real\.$/);
});

test('a thread moved to this Mac is let go; one moved to another runner is followed there', async () => {
  const f = fake();
  const fr = f.make();
  fr.add({ threadId: 'far1', runnerId: 'pixel', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  f.set('idle', '2026-11-20T10:01:00Z', turn(1, ['Report.']));
  f.s.row = { ...f.s.row!, runnerId: 'cloud' } as typeof f.s.row;
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0]!.text, /From Cloud box,/);
  f.s.row = { ...f.s.row!, runnerId: 'm5' } as typeof f.s.row;
  await f.tick(fr);
  assert.deepEqual(fr.watching(), []);
});

test("a turn's late reply follows even when that turn fills the whole page", async () => {
  const f = fake();
  const fr = f.make();
  fr.add({ threadId: 'far1', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  const long = (end: FarRow[]): FarRow[] => [...Array.from({ length: 100 - end.length }, (_, i): FarRow => ({ seq: i, role: 'tool', text: 'Ran it', toolKind: 'command', turn: 't1' })), ...end];
  f.set('idle', '2026-11-20T10:01:00Z', long([]));
  await f.tick(fr);
  await f.tick(fr);
  f.s.rows = long([{ seq: 200, role: 'assistant', text: 'Real.', turn: 't1' }]);
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1]!.text, /Real\.$/);
});

test("a handover's old runner, finishing a look late, doesn't undo what the new one passed on", async () => {
  const f = fake();
  const old = f.make();
  old.add({ threadId: 'far1', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  f.set('idle', '2026-11-20T10:01:00Z', turn(1, ['Report.']));
  await f.tick(old);
  // The old runner's next look waits on the backend while the new one sends.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slow = new FarReports({ ...(old as unknown as { deps: ConstructorParameters<typeof FarReports>[0] }).deps, row: async () => (await gate, f.s.row) });
  const late = (f.s.now += 15_000, slow.tick());
  const now = f.make();
  await f.tick(now);
  assert.equal(f.sent.length, 1);
  release();
  await late;
  await f.tick(now);
  await f.tick(now);
  assert.equal(f.sent.length, 1, 'sent once, by the new runner');
});

test("a turn's reply is its words before end_turn, not narration or what Mike changed", () => {
  const t = 't1';
  const rows = (...r: [string, string, boolean?][]): FarRow[] =>
    r.map(([role, text, summary], i) => ({ seq: i, role: role === 'mcp' ? 'tool' : role, text, turn: t, ...(role === 'mcp' ? { toolKind: 'mcp' } : role === 'tool' ? { toolKind: 'command' } : {}), ...(summary ? { summary } : {}) }));
  // Narration, a command, end_turn and its bullets: the bullets are the report.
  assert.equal(replyOf(rows(['user', 'go'], ['assistant', 'Let me look.'], ['tool', 'Ran it'], ['mcp', 'end_turn'], ['assistant', '- Found it', true]), t), '- Found it');
  // The report, a pin, end_turn and its bullets: the report.
  assert.equal(replyOf(rows(['user', 'go'], ['tool', 'Ran it'], ['assistant', 'The report.'], ['mcp', 'Pin x'], ['mcp', 'end_turn'], ['assistant', '- Found it', true]), t), 'The report.');
  // Mike wrote into the running turn: only what came after.
  assert.equal(replyOf(rows(['user', 'go'], ['assistant', 'Doing A.'], ['user', 'No, B.'], ['assistant', 'Did B.']), t), 'Did B.');
});

// hwt, 19 Dec 2026: a thread on harry-core (a runner key) messaged from the
// Mac couldn't send its answer back ("No thread with id"). The Mac watches
// it for the one reply to the message, and only that one.
const ME = 'c0ffee01-aaaa-4bbb-8ccc-000000000001';
const ASKED = `${AGENT_MESSAGE_PREFIX}"Ask about runners" (c0ffee01)]\n\nIs harry-main a runner?`;
// A turn there that a message from ME started.
const asked = (n: number, texts: string[]): FarRow[] => turn(n, texts).map((r) => (r.role === 'user' ? { ...r, text: ASKED } : r));
function messagedFake() {
  const f = fake();
  f.s.here.add(ME);
  const fr = f.make();
  return { f, fr, watch: () => fr.addMessaged({ threadId: 'fa05eeee-0000', runnerId: 'cloud', runnerName: 'Cloud box', starter: ME, by: 'auto' }) };
}

test('a thread messaged from here passes back only the reply to the message, once', async () => {
  const { f, fr, watch } = messagedFake();
  // Two turns ended there before the message.
  f.set('idle', '2026-11-20T10:00:00Z', [...turn(1, ['Old one.']), ...turn(2, ['Old two.'])]);
  assert.ok(await watch(), 'watched');
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 0, "turns from before the message aren't passed back");
  // The message starts a turn there, which ends.
  f.set('running', '2026-11-20T10:02:00Z', [...f.s.rows, ...asked(3, [])]);
  await f.tick(fr);
  f.set('idle', '2026-11-20T10:03:00Z', [...turn(1, ['Old one.']), ...turn(2, ['Old two.']), ...asked(3, ['harry-main is not a runner yet.'])]);
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0]!.to, ME);
  assert.match(f.sent[0]!.text, /where this thread messaged it/);
  assert.match(f.sent[0]!.text, /harry-main is not a runner yet\.$/);
  assert.equal(f.sent[0]!.outside, undefined);
  assert.deepEqual(fr.watching(), [], 'one reply, then the watch ends');
  // A later turn there goes nowhere.
  f.set('idle', '2026-11-20T10:09:00Z', [...f.s.rows, ...turn(4, ['Unrelated.'])]);
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
});

// The review's repro: the backend lags that runner, so a turn that had
// ended there before the message got rows after the line once they landed.
test("a messaged thread's earlier turn reaching the backend late isn't passed back as the answer", async () => {
  const { f, fr, watch } = messagedFake();
  // As the message went: turn 1, and only turn 2's first row.
  f.set('running', '2026-11-20T10:00:00Z', [...turn(1, ['One.']), turn(2, [])[0]!]);
  await watch();
  // Turn 2's reply lands; the thread goes idle before the message is taken.
  f.set('idle', '2026-11-20T10:01:00Z', [...turn(1, ['One.']), ...turn(2, ['Turn two, not the answer.'])]);
  await f.tick(fr);
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 0);
  assert.deepEqual(fr.watching(), ['fa05eeee-0000'], 'still waiting for its own turn');
  // Then the message's own turn answers.
  f.set('idle', '2026-11-20T10:02:00Z', [...f.s.rows, ...asked(3, ['The answer.'])]);
  await f.tick(fr);
  await f.tick(fr);
  assert.deepEqual(f.sent.map((x) => x.text.split('\n\n').at(-1)), ['The answer.']);
});

test('a message that went into a running turn there gets what that turn said after it', async () => {
  const { f, fr, watch } = messagedFake();
  f.set('running', '2026-11-20T10:00:00Z', [...turn(2, ['Working on it.'])]);
  await watch();
  // The message is steered into turn 2, which answers it and ends.
  const into: FarRow[] = [{ seq: 215, role: 'user', text: ASKED, turn: 't2' }, { seq: 220, role: 'assistant', text: 'No, not yet.', turn: 't2' }];
  f.set('idle', '2026-11-20T10:01:00Z', [...turn(2, ['Working on it.']), ...into]);
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0]!.text, /\n\nNo, not yet\.$/);
});

test("a messaged thread's turn that's off the newest page is read on from the line", async () => {
  const { f, fr, watch } = messagedFake();
  f.s.newest = ROWS;
  f.set('idle', '2026-11-20T10:00:00Z', turn(1, ['One.']));
  await watch();
  // The message's turn, then a long one (someone else's) pushing it off the newest page.
  const long: FarRow[] = [{ seq: 400, role: 'user', text: 'go', turn: 't4' }, ...Array.from({ length: 150 }, (_, i) => ({ seq: 401 + i, role: 'assistant', text: `Step ${i}.`, turn: 't4' }))];
  f.set('idle', '2026-11-20T10:05:00Z', [...turn(1, ['One.']), ...asked(3, ['Three, the answer.']), ...long]);
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0]!.text, /Three, the answer\.$/);
});

test("a messaged thread's reply waits for all its notes rather than going back held for being long", async () => {
  const { f, fr, watch } = messagedFake();
  // Ten rows a page: a look reads 100 (NOTE_PAGES), and the thread has more.
  f.s.page = 10;
  const old = Array.from({ length: 60 }, (_, i) => turn(i + 1, [`Turn ${i + 1}.`])).flat();
  f.set('idle', '2026-11-20T10:00:00Z', old);
  await watch();
  f.set('idle', '2026-11-20T10:01:00Z', [...old, ...asked(61, ['Answer.'])]);
  for (let i = 0; i < 4; i++) await f.tick(fr);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0]!.outside, undefined);
  assert.ok(f.s.pagesRead > 10, 'read over more than one look');
});

// The review's finding 5: a thread there whose first rows the backend let
// go, and that only agents write to, never gets Harry's lift, so the reply
// came back held though no email was ever there. Its runner now says so.
test("a messaged thread's runner saying nothing holds it back lets the reply go back unheld, and only that", async () => {
  const router = (n: number, text: string): FarRow[] => turn(n, [text]).map((r) => (r.role === 'user' ? { ...r, text: `${AGENT_MESSAGE_PREFIX}"Router" (aaaaaaaa)]\n\nNext job.` } : r));
  const kept = [...router(5, 'Five.'), ...router(6, 'Six.'), ...router(7, 'Seven.')];
  const notHeld: FarRow = { seq: 801, role: 'note', text: HWT_NOT_HELD };
  const run = async (after: FarRow[]) => {
    const { f, fr, watch } = messagedFake();
    f.set('idle', '2026-11-20T10:00:00Z', kept);
    await watch();
    f.set('idle', '2026-11-20T10:01:00Z', [...kept, ...asked(8, ['Answer.']), ...after].sort((a, b) => a.seq - b.seq));
    await f.tick(fr);
    await f.tick(fr);
    assert.equal(f.sent.length, 1);
    return f.sent[0]!.outside;
  };
  assert.equal(await run([]), 'outside', 'with nothing said, as before');
  assert.equal(await run([notHeld]), undefined);
  // An email reaching it after that still holds the reply back.
  assert.equal(await run([notHeld, { seq: 805, role: 'note', text: outsideNote('email', 'claude', 'full'), turn: 't8' }]), 'email');
  // The words in an agent's message aren't the runner's note.
  assert.equal(await run([{ seq: 801, role: 'user', text: `${AGENT_MESSAGE_PREFIX}"Router" (aaaaaaaa)]\n\n${HWT_NOT_HELD}`, turn: 't8' }]), 'outside');
});

const undoOf = (w: MessagedWatch): (() => void) => {
  assert.equal(typeof w, 'function', 'watched');
  return w as () => void;
};

test("a messaged watch is undone when the send fails, and never takes over another thread's watch", async () => {
  const f = fake();
  const fr = f.make();
  f.set('idle', '2026-11-20T10:00:00Z', turn(1, ['Old.']));
  undoOf(await fr.addMessaged({ threadId: 'fa06ffff-0000', runnerName: 'Cloud box', starter: 'starter1', by: 'full' }))();
  assert.deepEqual(fr.watching(), []);
  fr.add({ threadId: 'fa07aaaa-0000', runnerName: 'Pixel', starter: 'starter1', by: 'full' });
  // Another thread here is told where the replies go (19 Dec review, finding 8).
  assert.deepEqual(await fr.addMessaged({ threadId: 'fa07aaaa-0000', runnerName: 'Pixel', starter: 'other', by: 'full' }), { elsewhere: 'starter1' });
  // Its starter's message: every turn's reply comes back already.
  undoOf(await fr.addMessaged({ threadId: 'fa07aaaa-0000', runnerName: 'Pixel', starter: 'starter1', by: 'full' }))();
  assert.deepEqual(fr.watching(), ['fa07aaaa-0000']);
});

// 19 Dec review, finding 8: a second message from the same thread found the
// watch, and the first reply ended it, so the second's answer never came.
test('two messages from one thread there each get their answer: in turns of their own, or one turn for both', async () => {
  // Their own turns, both sent before either is answered.
  {
    const { f, fr, watch } = messagedFake();
    f.set('idle', '2026-11-20T10:00:00Z', turn(1, ['Old.']));
    await watch();
    await watch();
    f.set('idle', '2026-11-20T10:01:00Z', [...turn(1, ['Old.']), ...asked(2, ['First answer.'])]);
    await f.tick(fr);
    await f.tick(fr);
    assert.deepEqual(f.sent.map((x) => x.text.split('\n\n').at(-1)), ['First answer.']);
    assert.deepEqual(fr.watching(), ['fa05eeee-0000'], 'the second is still owed');
    f.set('idle', '2026-11-20T10:02:00Z', [...f.s.rows, ...asked(3, ['Second answer.'])]);
    await f.tick(fr);
    await f.tick(fr);
    await f.tick(fr);
    assert.deepEqual(f.sent.map((x) => x.text.split('\n\n').at(-1)), ['First answer.', 'Second answer.']);
    assert.deepEqual(fr.watching(), [], 'none owed now');
  }
  // Both steered into one running turn there: one reply answers both.
  {
    const { f, fr, watch } = messagedFake();
    f.set('running', '2026-11-20T10:00:00Z', turn(2, ['Working on it.']));
    await watch();
    await watch();
    const into: FarRow[] = [
      { seq: 215, role: 'user', text: ASKED, turn: 't2' },
      { seq: 216, role: 'user', text: ASKED, turn: 't2' },
      { seq: 220, role: 'assistant', text: 'Both answered.', turn: 't2' },
    ];
    f.set('idle', '2026-11-20T10:01:00Z', [...turn(2, ['Working on it.']), ...into]);
    await f.tick(fr);
    await f.tick(fr);
    assert.deepEqual(f.sent.map((x) => x.text.split('\n\n').at(-1)), ['Both answered.']);
    assert.deepEqual(fr.watching(), []);
    // A later turn there goes nowhere, even one that row reached the backend late with.
    f.set('idle', '2026-11-20T10:05:00Z', [...f.s.rows, { seq: 217, role: 'user', text: ASKED, turn: 't2' }, ...turn(3, ['Unrelated.'])]);
    await f.tick(fr);
    await f.tick(fr);
    assert.equal(f.sent.length, 1);
  }
});

test('a second message that fails to send owes nothing, and the watch ends with the first answer', async () => {
  const { f, fr, watch } = messagedFake();
  f.set('idle', '2026-11-20T10:00:00Z', turn(1, ['Old.']));
  await watch();
  undoOf(await watch())();
  f.set('idle', '2026-11-20T10:01:00Z', [...turn(1, ['Old.']), ...asked(2, ['The answer.'])]);
  await f.tick(fr);
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(fr.watching(), []);
});

test('a message sent while the thread is being looked at still gets its answer', async () => {
  const { f, fr, watch } = messagedFake();
  f.set('idle', '2026-11-20T10:00:00Z', turn(1, ['Old.']));
  await watch();
  f.set('idle', '2026-11-20T10:01:00Z', [...turn(1, ['Old.']), ...asked(2, ['First answer.'])]);
  await f.tick(fr);
  // The look that passes the first answer on: the second message goes as it reads.
  f.s.duringRows = () => watch();
  await f.tick(fr);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(fr.watching(), ['fa05eeee-0000'], "the look's write kept the message sent meanwhile");
  f.set('idle', '2026-11-20T10:02:00Z', [...f.s.rows, ...asked(3, ['Second answer.'])]);
  await f.tick(fr);
  await f.tick(fr);
  await f.tick(fr);
  assert.deepEqual(f.sent.map((x) => x.text.split('\n\n').at(-1)), ['First answer.', 'Second answer.']);
  assert.deepEqual(fr.watching(), []);
});

test("a send whose thread can't be read for its line says so in the log, and watches nothing", async () => {
  const { f, fr, watch } = messagedFake();
  f.s.failRows = true;
  await assert.rejects(watch(), /backend down/);
  assert.deepEqual(fr.watching(), []);
  assert.match(f.s.warnings.join('\n'), /couldn't watch another runner's thread for the reply/);
});
