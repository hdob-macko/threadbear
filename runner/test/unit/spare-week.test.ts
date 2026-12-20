import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHarness, tick, tmpDir } from '../helpers/fakes.ts';
import { FakeClock } from '../../src/clock.ts';
import { nullLogger } from '../../src/log.ts';
import { SpareWeek, brief, burnRate, dueWindows, looksByItself, projections, samplesFrom, spareWeekBinding, threadStalled } from '../../src/spare-week.ts';
import { ErrorCode, RpcError, type Account, type Pool, type UsageWindow } from '../../src/protocol.ts';
import type { HistoryRow } from '../../src/usage-history.ts';
import type { SpareWeekVia } from '../../src/hwt/spare-week-via.ts';

const H = 3_600_000;
const NOW = Date.parse('2026-11-18T04:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function login(id: string, windows: UsageWindow[], extra: Partial<Account> = {}): Account {
  return { id, provider: 'claude', title: id, configDir: `/x/${id}`, email: `${id}@example.com`, usage: { windows, readAt: iso(NOW), source: 'live' }, ...extra };
}

// A week that started (168 - hoursLeft) hours ago, with `left` % remaining.
function week(left: number, hoursLeft: number, kind: 'weekly' | 'weekly_model' = 'weekly', title = 'Weekly'): UsageWindow {
  return { kind, title, remainingPercent: left, resetsAt: iso(NOW + hoursLeft * H) };
}

test('burn rate is the larger of the last day and the whole week so far', () => {
  const start = NOW - 100 * H;
  // 50% gone over 100 h is 0.5%/h; the last day's readings say 2%/h.
  const samples: [number, number][] = [
    [NOW - 10 * H, 70],
    [NOW, 50],
  ];
  assert.equal(burnRate(samples, start, 50, NOW), 2);
  // A quiet last day doesn't make it look slower than the week's average.
  assert.equal(burnRate([[NOW - 10 * H, 50], [NOW, 50]], start, 50, NOW), 0.5);
  // Too early in the window, with no readings: nothing to go on.
  assert.equal(burnRate([], NOW - 2 * H, 99, NOW), 0);
});

test('a week due within a day with 30% or more spare is due, once per stage', () => {
  // 150 h in, 60% left, using 40/150 %/h: ~55% left at the reset in 18 h.
  const a = login('claude-1', [week(60, 18)]);
  const due = dueWindows([a], () => [], {}, NOW);
  assert.equal(due.length, 1);
  assert.equal(due[0]!.stage, 'early');
  assert.ok(due[0]!.leftAtReset > 50);
  const key = `claude-1|weekly|${a.usage!.windows[0]!.resetsAt}`;
  assert.equal(dueWindows([a], () => [], { [key]: ['early'] }, NOW).length, 0);
  // Further out than a day: not yet (Mike, 18 Nov).
  assert.equal(dueWindows([login('c', [week(60, 30)])], () => [], {}, NOW).length, 0);
  // Little left over: nothing.
  assert.equal(dueWindows([login('c', [week(25, 18)])], () => [], {}, NOW).length, 0);
});

test('the last call is 8 hours out, at 20%, and an early one is skipped after it', () => {
  const a = login('claude-1', [week(24, 6)]);
  const due = dueWindows([a], () => [], {}, NOW);
  assert.equal(due[0]?.stage, 'last-call');
  const key = `claude-1|weekly|${a.usage!.windows[0]!.resetsAt}`;
  assert.equal(dueWindows([a], () => [], { [key]: ['last-call'] }, NOW).length, 0);
});

test('reset readings a second apart keep the stages already said, across a minute boundary', () => {
  const reset = NOW + 18 * H;
  const w = { ...week(83, 18), resetsAt: iso(reset - 1_000) };
  const a = login('codex-1', [w]);
  const key = `codex-1|weekly|${iso(reset)}`;
  const done = { [key]: ['early'] as ('early' | 'last-call')[] };
  assert.deepEqual(dueWindows([a], () => [], done, NOW), []);
  w.resetsAt = iso(reset + 1_000);
  assert.deepEqual(dueWindows([a], () => [], done, NOW), []);
  // An early nudge still leaves one last call, even when another reading
  // of this same reset differs by a second.
  assert.equal(dueWindows([a], () => [], done, NOW + 12 * H)[0]?.stage, 'last-call');
  assert.deepEqual(dueWindows([a], () => [], {
    [key]: ['early'],
    [`codex-1|weekly|${iso(reset - 1_000)}`]: ['last-call'],
  }, NOW + 12 * H), []);
});

test('one reset history does not silence another account, model or a genuinely different reset', () => {
  const w = week(83, 18);
  const said = { [`a|weekly|${w.resetsAt}`]: ['early'] as ('early' | 'last-call')[] };
  assert.equal(dueWindows([login('b', [w])], () => [], said, NOW).length, 1);
  assert.equal(dueWindows([login('a', [{ ...w, kind: 'weekly_model', title: 'Weekly Fable' }])], () => [], said, NOW).length, 1);
  const models = { [`a|weekly_model:Weekly Fable|${w.resetsAt}`]: ['early'] as ('early' | 'last-call')[] };
  assert.equal(dueWindows([login('a', [{ ...w, kind: 'weekly_model', title: 'Weekly Opus' }])], () => [], models, NOW).length, 1);
  const nextWeek = { ...w, resetsAt: iso(NOW + (18 + 168) * H) };
  assert.equal(dueWindows([login('a', [nextWeek])], () => [], said, NOW + 168 * H).length, 1);
  assert.equal(dueWindows([login('a', [{ ...w, resetsAt: iso(NOW + 20 * H) }])], () => [], said, NOW).length, 1);
});

test("signed out, ended, blocked or unread logins are passed over", () => {
  const w = [week(60, 18)];
  for (const extra of [{ signedOut: true }, { planEnded: true }] as Partial<Account>[]) {
    assert.equal(dueWindows([login('x', w, extra)], () => [], {}, NOW).length, 0);
  }
  const blocked = login('x', w);
  blocked.usage!.blocked = true;
  assert.equal(dueWindows([blocked], () => [], {}, NOW).length, 0);
  assert.equal(dueWindows([{ ...login('x', w), usage: undefined }], () => [], {}, NOW).length, 0);
});

test("a model's own week can't be left with more than the main week will have", () => {
  // The main week resets later and is nearly gone; Fable's resets in 10 h
  // with 80% left, but only the main week's few % can spend it.
  const a = login('claude-1', [week(5, 30), week(80, 10, 'weekly_model', 'Weekly Fable')]);
  const p = projections(a, () => [], NOW);
  const fable = p.find((x) => x.window.kind === 'weekly_model')!;
  assert.ok(fable.leftAtReset <= 5);
  assert.equal(dueWindows([a], () => [], {}, NOW).length, 0);
  // One that resets with the main week is said by the main week's line.
  const same = login('claude-1', [week(60, 18), week(80, 18, 'weekly_model', 'Weekly Fable')]);
  assert.deepEqual(projections(same, () => [], NOW).map((x) => x.window.kind), ['weekly']);
  same.usage!.windows[0]!.resetsAt = iso(NOW + 18 * H - 1_000);
  assert.deepEqual(projections(same, () => [], NOW).map((x) => x.window.kind), ['weekly']);
  same.usage!.windows[0]!.remainingPercent = 5;
  assert.deepEqual(dueWindows([same], () => [], {}, NOW), []);
});

test('history samples are matched by kind, and a model week by its title', () => {
  const rows: HistoryRow[] = [
    { accountId: 'a', kind: 'weekly', samples: [[1, 50]] },
    { accountId: 'a', kind: 'weekly_model', title: 'Weekly Fable', samples: [[2, 70]] },
  ];
  const s = samplesFrom(rows);
  assert.deepEqual(s('a', week(50, 10)), [[1, 50]]);
  assert.deepEqual(s('a', week(50, 10, 'weekly_model', 'Weekly Fable')), [[2, 70]]);
  assert.deepEqual(s('b', week(50, 10)), []);
});

test("the brief names the login and its pool, asks before starting, and has nothing of anyone's own setup", () => {
  const a = login('claude-2', [week(60, 18)], { note: 'Convex work only' });
  const pools: Pool[] = [{ id: 'convex', title: 'Convex', accountIds: ['claude-2'] }];
  const text = brief({ account: a, pools, projections: projections(a, () => [], NOW), stage: 'last-call', byHand: false, now: NOW });
  // By the login's name, never its email (hwt, 19 Dec 2026).
  assert.match(text, /The login: claude-2 /);
  assert.doesNotMatch(text, /@example\.com/);
  assert.match(text, /"Convex work only"/);
  assert.match(text, /pool Convex/);
  assert.match(text, /last call/);
  assert.match(text, /Ask, don't start/);
  assert.match(text, /account "claude-2"/);
  assert.doesNotMatch(text, /Mike|dev\/me|misc/);
});

// hwt, 19 Dec 2026: the first message was all agent checklist, with ISO dates and the login's email.
test('the first message opens with a plain summary for the person, then the full brief for the agent', () => {
  const a = login('claude-4', [week(95, 5)]);
  const ps = projections(a, () => [], NOW);
  const text = brief({ account: a, pools: [], projections: ps, stage: 'last-call', byHand: false, now: NOW });
  const [plain, ...agent] = text.split('\n\nFor the agent:\n');
  assert.equal(agent.length, 1);
  // Who, how much, when in their own time, and what happens next. Nothing of the agent's tools.
  assert.match(plain!, /^claude-4's week is about to go partly unused: about \d+% of its weekly allowance would go unused, as it resets [^(]+ \(in about 5 hours\)\./);
  assert.match(plain!, /suggest 2 to 4 jobs/);
  assert.match(plain!, /ask before starting any/);
  assert.doesNotMatch(plain!, /\d{4}-\d{2}-\d{2}T|list_accounts|end_turn|create_thread|@/);
  assert.equal(plain!.split('\n').length, 1);
  // The agent still gets all of it: the exact reset and the checklist.
  assert.ok(agent[0]!.includes(iso(NOW + 5 * H)));
  assert.match(agent[0]!, /What to do:/);
  assert.match(agent[0]!, /end_turn/);
  // Pressed by hand, it says so.
  const byHand = brief({ account: a, pools: [], projections: ps, byHand: true, now: NOW });
  assert.match(byHand, /^You pressed Find work for it on claude-4: about \d+% of its weekly allowance would go unused, as it resets /);
  // A model's own week (resetting later than the main one) is named; with nothing to project yet there is still a plain first line.
  const model = login('claude-4', [week(60, 20), week(80, 40, 'weekly_model', 'Weekly Fable')]);
  assert.match(brief({ account: model, pools: [], projections: projections(model, () => [], NOW), byHand: false, now: NOW }), /; about \d+% of its Weekly Fable allowance would go unused/);
  assert.match(brief({ account: login('claude-4', []), pools: [], projections: [], byHand: true, now: NOW }), /^claude-4's week may go partly unused\. The agent in this thread/);
  // Asked again after an error: says why before anything else.
  const again = brief({ account: a, pools: [], projections: ps, stage: 'last-call', byHand: false, again: true, now: NOW });
  assert.match(again, /^The first try at this stopped with an error before it could start, so Threadbear is asking again\. claude-4's week is about to go partly unused/);
});

function rig(accounts: Account[], opts: { on?: boolean; looks?: boolean; home?: string; startId?: number; via?: SpareWeekVia } = {}) {
  const clock = new FakeClock(NOW);
  const started: { text: string; title: string; accountId: string; model?: string; cwd?: string; why: string }[] = [];
  const sent: { threadId: string; text: string; wakeReason?: string }[] = [];
  const archived = new Set<string>();
  const stalled = new Set<string>();
  // hwt: what the alert told the person with no thread, and the logins whose model list it asked to read again.
  const notices: string[] = [];
  const refreshed: string[] = [];
  // `where`: the login and model an open thread really has, when it isn't the route's; `connected`: whether the app is open.
  const s = { on: opts.on ?? true, looks: opts.looks ?? true, accounts, via: opts.via, connected: true, where: new Map<string, { accountId: string; model?: string }>() };
  const home = opts.home ?? tmpDir('tb-spare-week-');
  const sw = new SpareWeek({
    home,
    clock,
    log: nullLogger,
    on: () => s.on,
    looks: () => s.looks,
    accounts: () => s.accounts,
    pools: () => [{ id: 'misc', title: 'Misc', accountIds: accounts.map((a) => a.id), folders: ['~/dev'] }],
    history: () => [],
    start: (r) => {
      started.push(r);
      return `t${(opts.startId ?? 0) + started.length}`;
    },
    open: (id) => !archived.has(id),
    send: (threadId, text, wakeReason) => sent.push({ threadId, text, wakeReason }),
    stalled: (id) => stalled.has(id) && !archived.has(id),
    via: () => s.via,
    refreshModels: (id) => refreshed.push(id),
    notice: (m) => notices.push(m),
    appConnected: () => s.connected,
    where: (id) => s.where.get(id),
  });
  return { sw, clock, started, sent, archived, stalled, notices, refreshed, s, home };
}

test('an archived suggestion stays said after a restart and a jittered reset reading', () => {
  const reset = NOW + 20 * H;
  const first = rig([login('codex-1', [{ ...week(83, 20), resetsAt: iso(reset + 1_000) }])]);
  assert.equal(first.sw.check().length, 1);
  first.archived.add('t1');
  const next = rig([login('codex-1', [week(83, 20)])], { home: first.home, startId: 1 });
  next.archived.add('t1');
  assert.deepEqual(next.sw.check(), []);
  assert.equal(next.started.length, 0);
  next.clock.advance(14 * H);
  assert.equal(next.sw.check()[0]?.stage, 'last-call');
  assert.equal(next.started.length, 1);
  next.s.accounts[0]!.usage!.windows[0]!.resetsAt = iso(reset + 1_000);
  assert.deepEqual(next.sw.check(), []);
  assert.equal(next.started.length, 1);
  assert.equal(next.sent.length, 0);
  // A deliberate click can still open a fresh suggestion after archiving.
  next.archived.add('t2');
  assert.equal(next.sw.findWork('codex-1').started, true);
});

test('a model week sharing the main reset does not gain another nudge when only the main reading jitters', () => {
  const a = login('claude-1', [week(60, 20), week(80, 20, 'weekly_model', 'Weekly Fable')]);
  const { sw, archived, started } = rig([a]);
  assert.equal(sw.check().length, 1);
  archived.add('t1');
  a.usage!.windows[0]!.resetsAt = iso(NOW + 20 * H - 1_000);
  assert.deepEqual(sw.check(), []);
  assert.equal(started.length, 1);
});

test('the check starts one thread pinned to the login, and the last call goes to it', () => {
  const { sw, clock, started, sent, s } = rig([login('claude-1', [week(60, 20)])]);
  assert.equal(sw.check().length, 1);
  assert.equal(started.length, 1);
  assert.equal(started[0]!.accountId, 'claude-1');
  assert.equal(started[0]!.cwd, '~/dev');
  // Again straight away: already said.
  assert.equal(sw.check().length, 0);
  // 14 hours on it's the last call, still with plenty left: to the same thread.
  clock.advance(14 * H);
  s.accounts = [{ ...login('claude-1', [week(55, 6)]) }];
  s.accounts[0]!.usage!.windows[0]!.resetsAt = iso(NOW + 20 * H);
  assert.equal(sw.check()[0]?.stage, 'last-call');
  assert.equal(started.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.threadId, 't1');
});

// hwt, 19 Dec 2026: claude-3 and claude-4 are signed in as one email, so both threads were titled
// "Ideas for <that email>'s spare week", and the address sat in the title.
test('two logins on one email each get a thread titled by login name, with no email in the title or the message', () => {
  const email = 'shared@example.org';
  const { sw, started } = rig([login('claude-3', [week(60, 20)], { email }), login('claude-4', [week(70, 20)], { email })]);
  assert.equal(sw.check().length, 2);
  assert.deepEqual(started.map((t) => t.title), ["Ideas for claude-3's spare week", "Ideas for claude-4's spare week"]);
  assert.deepEqual(started.map((t) => t.accountId), ['claude-3', 'claude-4']);
  for (const t of started) {
    assert.doesNotMatch(t.title, /@|example\.org/);
    assert.doesNotMatch(t.text, /@|example\.org/);
  }
  // By hand too, and for a login with no email at all.
  const hand = rig([login('claude-4', [week(70, 120)], { email })], { on: false });
  hand.sw.findWork('claude-4');
  assert.equal(hand.started[0]!.title, "Ideas for claude-4's spare week");
  const bare = rig([login('codex-1', [week(70, 20)], { email: undefined })]);
  bare.sw.check();
  assert.equal(bare.started[0]!.title, "Ideas for codex-1's spare week");
});

// hwt, 19 Dec 2026: claude-4's suggestion thread started at 12:58, its settings look at a big folder
// timed out 15 minutes later, and nothing asked again: it sat in error until Harry wrote at 17:24.
test('a suggestion thread whose try stopped with an error is asked again at the next check, twice at most, and the count survives a restart', () => {
  const first = rig([login('claude-4', [week(95, 5)])]);
  assert.equal(first.sw.check().length, 1);
  assert.equal(first.started.length, 1);
  // Fine so far: nothing to say again.
  first.clock.advance(30 * 60_000);
  assert.deepEqual(first.sw.check(), []);
  assert.equal(first.sent.length, 0);
  // Its try failed before it could start.
  first.stalled.add('t1');
  first.clock.advance(30 * 60_000);
  assert.deepEqual(first.sw.check(), []);
  assert.equal(first.started.length, 1);
  assert.equal(first.sent.length, 1);
  assert.equal(first.sent[0]!.threadId, 't1');
  assert.equal(first.sent[0]!.wakeReason, 'Its last try stopped with an error');
  assert.match(first.sent[0]!.text, /^The first try at this stopped with an error before it could start, so Threadbear is asking again\. claude-4's week is about to go partly unused/);
  assert.match(first.sent[0]!.text, /account "claude-4"/);
  // After a restart the count is kept: one more try, then no more, and never a second thread.
  const next = rig([login('claude-4', [week(95, 5)])], { home: first.home, startId: 1 });
  next.stalled.add('t1');
  for (let i = 0; i < 4; i++) {
    next.clock.advance(30 * 60_000);
    assert.deepEqual(next.sw.check(), []);
  }
  assert.equal(next.sent.length, 1);
  assert.equal(next.sent[0]!.wakeReason, 'Its last try stopped with an error');
  assert.equal(next.started.length, 0);
});

test("a stalled thread isn't asked again when its login has little left, is signed out, or the thread is closed; and the last call isn't doubled", () => {
  const { sw, clock, started, sent, stalled, archived, s } = rig([login('claude-4', [week(95, 5)])]);
  sw.check();
  stalled.add('t1');
  clock.advance(30 * 60_000);
  // Spent meanwhile: nothing worth suggesting jobs for. (The same reset throughout, so none of
  // these is a new week for the check itself to speak about.)
  s.accounts = [login('claude-4', [week(10, 5)])];
  sw.check();
  assert.equal(sent.length, 0);
  s.accounts = [login('claude-4', [week(95, 5)], { signedOut: true })];
  sw.check();
  assert.equal(sent.length, 0);
  // Back to plenty: asked again.
  s.accounts = [login('claude-4', [week(95, 5)])];
  sw.check();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.wakeReason, 'Its last try stopped with an error');
  // Archived: left alone, not asked, and its slot goes.
  archived.add('t1');
  clock.advance(30 * 60_000);
  sw.check();
  assert.equal(sent.length, 1);
  assert.equal(started.length, 1);
  // Not the same check as a last call to the same thread: one message, not two.
  const late = rig([login('claude-1', [week(60, 20)])]);
  late.sw.check();
  late.stalled.add('t1');
  late.clock.advance(14 * H);
  late.s.accounts = [login('claude-1', [week(55, 6)])];
  late.s.accounts[0]!.usage!.windows[0]!.resetsAt = iso(NOW + 20 * H);
  assert.equal(late.sw.check()[0]?.stage, 'last-call');
  assert.equal(late.sent.length, 1);
  assert.equal(late.sent[0]!.wakeReason, undefined);
  late.clock.advance(30 * 60_000);
  late.sw.check();
  assert.equal(late.sent.length, 2);
  assert.equal(late.sent[1]!.wakeReason, 'Its last try stopped with an error');
});

test('off, or on a second runner, the check starts nothing', () => {
  assert.equal(rig([login('claude-1', [week(60, 20)])], { on: false }).sw.check().length, 0);
  const second = rig([login('claude-1', [week(60, 20)])], { looks: false });
  second.sw.check();
  assert.equal(second.started.length, 0);
});

test('automatic nudges are runner messages in the event log, while Find work is a user action', async () => {
  const h = makeHarness();
  const clock = new FakeClock(NOW);
  const a = login('claude-3', [week(60, 20)]);
  const archived = new Set<string>();
  const sw = new SpareWeek({
    home: h.home, clock, log: nullLogger,
    on: () => true, looks: () => true,
    accounts: () => [a], pools: () => [], history: () => [],
    open: (id) => !archived.has(id),
    ...spareWeekBinding(h.runner),
  });
  sw.check();
  const id = h.runner.list()[0]!.id;
  // Pinned to the login the alert is about, from the start, and titled by its name (hwt, 19 Dec 2026).
  assert.equal(h.runner.get(id).accountId, 'claude-3');
  assert.equal(h.runner.get(id).poolId, undefined);
  assert.equal(h.runner.get(id).title, "Ideas for claude-3's spare week");
  assert.equal(h.events(id).find((e) => e.type === 'user.message')?.origin, 'runner');
  assert.equal(h.events(id).find((e) => e.type === 'user.message')?.wakeReason, 'Its weekly allowance is about to reset');
  h.adapter.last.init();
  h.adapter.last.result();
  await tick();
  clock.advance(14 * H);
  assert.equal(sw.check()[0]?.stage, 'last-call');
  await tick();
  assert.deepEqual(h.events(id).filter((e) => e.type === 'user.message').map((e) => e.origin), ['runner', 'runner']);
  assert.deepEqual(h.events(id).filter((e) => e.type === 'user.message').map((e) => e.wakeReason), ['Its weekly allowance is about to reset', 'Its weekly allowance resets within hours']);
  archived.add(id);
  const manual = sw.findWork('claude-3');
  assert.equal(manual.started, true);
  assert.equal(h.events(manual.threadId).find((e) => e.type === 'user.message')?.origin, undefined);
  assert.equal(h.events(manual.threadId).find((e) => e.type === 'user.message')?.wakeReason, undefined);
});

// hwt: with the runner's own thread state, as main.ts wires it.
test("a thread whose first try failed before it got going counts as stalled, and the next check asks it again in the same thread", async () => {
  const h = makeHarness();
  const clock = new FakeClock(NOW);
  const a = login('claude-3', [week(95, 5)]);
  const sw = new SpareWeek({
    home: h.home, clock, log: nullLogger,
    on: () => true, looks: () => true,
    accounts: () => [a], pools: () => [], history: () => [],
    open: (id) => !h.runner.get(id).archivedAt,
    stalled: (id) => threadStalled(h.runner.get(id)),
    ...spareWeekBinding(h.runner),
  });
  sw.check();
  const id = h.runner.list()[0]!.id;
  assert.equal(h.runner.get(id).accountId, 'claude-3');
  // Just started: not stalled.
  assert.equal(threadStalled(h.runner.get(id)), false);
  // Its first try failed before a session began (a folder look that timed out, say).
  h.adapter.last.result('failed', undefined, 'Looking at ~/Projects took over 120 s.');
  await tick();
  assert.equal(h.runner.get(id).status, 'error');
  assert.equal(threadStalled(h.runner.get(id)), true);
  clock.advance(30 * 60_000);
  assert.deepEqual(sw.check(), []);
  await tick();
  assert.equal(h.runner.list().length, 1);
  const said = h.events(id).filter((e) => e.type === 'user.message');
  assert.deepEqual(said.map((e) => e.origin), ['runner', 'runner']);
  assert.deepEqual(said.map((e) => e.wakeReason), ['Its weekly allowance is about to reset', 'Its last try stopped with an error']);
  assert.match(String(said[1]!.text), /^The first try at this stopped with an error before it could start/);
  // That try got going (a session began) and then failed: a conversation to read, not a brief to repeat.
  h.adapter.last.init();
  h.adapter.last.result('failed', undefined, 'The API stopped answering.');
  await tick();
  assert.equal(h.runner.get(id).status, 'error');
  assert.equal(threadStalled(h.runner.get(id)), false);
  clock.advance(30 * 60_000);
  sw.check();
  await tick();
  assert.equal(h.events(id).filter((e) => e.type === 'user.message').length, 2);
  // The summary's own rules: an archived thread, or one waiting for room or the network, or running, is nobody's to ask.
  assert.equal(threadStalled({ status: 'error' }), true);
  assert.equal(threadStalled({ archivedAt: '2026-11-18T04:00:00.000Z', status: 'error' }), false);
  assert.equal(threadStalled({ status: 'error', waitingForRoom: { until: '2026-11-18T09:00:00.000Z' } }), false);
  assert.equal(threadStalled({ status: 'error', waitingForNetwork: { since: '2026-11-18T04:00:00.000Z' } }), false);
  assert.equal(threadStalled({ status: 'error', modelInUse: 'claude-haiku-5-5' }), false);
  assert.equal(threadStalled({ status: 'idle' }), false);
  assert.equal(threadStalled({ status: 'running' }), false);
});

// THREADBEAR-2H: a runner handing over to a new release kept its half-hourly
// check going, and as a draining runner can't start threads, each check that
// found a week due failed. Wired as main.ts does: looks while not draining,
// and the handover stops the timer.
test('a runner handing over neither checks nor tries to start a thread', () => {
  const clock = new FakeClock(NOW);
  const r = { draining: false, tries: 0, accounts: [] as Account[] };
  const sw = new SpareWeek({
    home: tmpDir('tb-spare-week-'),
    clock,
    log: nullLogger,
    on: () => true,
    looks: () => looksByItself({ draining: r.draining, secondRunner: false }),
    accounts: () => r.accounts,
    pools: () => [],
    history: () => [],
    start: () => {
      r.tries++;
      // runner.create on a draining runner (new-threads.ts).
      if (r.draining) throw new Error('This runner is handing over to a new one; start the thread there.');
      return `t${r.tries}`;
    },
    open: () => false,
    send: () => {},
  });
  sw.start();
  // The timer is recurring by now: its first tick has run, with nothing due.
  clock.advance(6 * 60_000);
  // The handover: draining, and the timer stopped. Then a week comes due.
  r.draining = true;
  sw.stop();
  assert.equal(clock.pending(), 0);
  r.accounts = [login('claude-1', [week(60, 20)])];
  clock.advance(3 * H);
  assert.equal(r.tries, 0);
  // Called anyway, the check doesn't reach the refusal either.
  assert.deepEqual(sw.check(), []);
  assert.equal(r.tries, 0);
  assert.equal(looksByItself({ draining: false, secondRunner: true }), false);
  assert.equal(looksByItself({ draining: false, secondRunner: false }), true);
});

test('Find work for it starts a thread whatever the thresholds, and a second press opens the same one', () => {
  // Five days out: too early for the check, but it's a click.
  const { sw, started, archived } = rig([login('claude-1', [week(70, 120)])], { on: false });
  assert.deepEqual(sw.findWork('claude-1'), { threadId: 't1', started: true });
  assert.match(started[0]!.text, /Find work for it/);
  assert.deepEqual(sw.findWork('claude-1'), { threadId: 't1', started: false });
  archived.add('t1');
  assert.deepEqual(sw.findWork('claude-1'), { threadId: 't2', started: true });
  assert.throws(() => sw.findWork('nobody'));
});

// hwt, 20 Dec 2026: a spare-week job runs through Magpie, on the one-account pool that spends the
// login's week, never on the raw login (claude-1 to claude-4 have no Executor, instructions or memory).
const VIA: SpareWeekVia = { login: 'magpie', pools: { 'claude-1': 'group/claude-harry-only', 'claude-2': 'group/claude-team-only' } };

// The login that talks to the hub, with the models it lists.
function magpie(ids: string[] | undefined): Account {
  const models = ids?.map((id) => ({ id, model: id.replace(/\[1m\]$/, ''), title: id }));
  return login('magpie', [], models ? { models } : {});
}

test('through Magpie the thread and its jobs run on the login\'s one-account pool, not on the login', () => {
  const { sw, started, sent, clock, s } = rig([login('claude-1', [week(60, 20)]), magpie(['group/harry[1m]', 'group/claude-harry-only[1m]'])], { via: VIA });
  assert.equal(sw.check().length, 1);
  assert.equal(started.length, 1);
  assert.equal(started[0]!.accountId, 'magpie');
  assert.equal(started[0]!.model, 'group/claude-harry-only[1m]');
  // Named for the login whose week it is, and in its folder.
  assert.equal(started[0]!.title, "Ideas for claude-1's spare week");
  assert.equal(started[0]!.cwd, '~/dev');
  const text = started[0]!.text;
  assert.match(text, /^claude-1's week is about to go partly unused: about \d+% of its weekly allowance would go unused, as it resets .*The agent in this thread \(on Magpie, in the pool group\/claude-harry-only, which spends only claude-1's allowance\) will suggest 2 to 4 jobs/);
  assert.match(text, /It runs through Magpie: this thread is on account "magpie", model "group\/claude-harry-only\[1m\]", a pool of claude-1's allowance alone/);
  assert.match(text, /create_thread: account "magpie" and model "group\/claude-harry-only\[1m\]" \(so it spends claude-1's week through Magpie; never account "claude-1" itself/);
  assert.doesNotMatch(text, /account "claude-1" \(so it spends this week\)/);
  assert.match(text, /Through Magpie you have Executor/);
  // Each job is checked as it starts: Threadbear quietly swaps a model a login doesn't list.
  assert.match(text, /6\. Check each job as you start it\. Before the first, list_accounts must show "group\/claude-harry-only\[1m\]" among "magpie"'s models: if it doesn't, start none, say so and ask\. create_thread's reply names the account and model the new thread really got: if the model isn't exactly "group\/claude-harry-only\[1m\]", Threadbear swapped it and the job would spend another allowance, so interrupt_thread it at once and tell me\./);
  assert.doesNotMatch(text, /@|example\.org/);
  // The last call goes to that thread, with the same way of running its jobs.
  clock.advance(14 * H);
  s.accounts = [login('claude-1', [week(55, 6)]), magpie(['group/claude-harry-only[1m]'])];
  s.accounts[0]!.usage!.windows[0]!.resetsAt = iso(NOW + 20 * H);
  assert.equal(sw.check()[0]?.stage, 'last-call');
  assert.equal(started.length, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.text, /account "magpie" and model "group\/claude-harry-only\[1m\]"/);
  // A pool that has no million-token window is in the list without the suffix.
  const plain = rig([login('claude-2', [week(60, 20)]), magpie(['group/claude-team-only'])], { via: VIA });
  plain.sw.check();
  assert.equal(plain.started[0]!.model, 'group/claude-team-only');
  // And with nothing set the alert is Mike's: on the login itself.
  const none = rig([login('claude-1', [week(60, 20)])]);
  none.sw.check();
  assert.equal(none.started[0]!.accountId, 'claude-1');
  assert.equal(none.started[0]!.model, undefined);
  assert.doesNotMatch(none.started[0]!.text, /Magpie/);
  assert.doesNotMatch(none.started[0]!.text, /6\. Check each job/);
});

test("a Codex login and the Magpie login itself aren't sent through a pool: they start as Mike's alert would", () => {
  const hub = login('magpie', [week(60, 20)], { models: [{ id: 'group/harry[1m]', model: 'group/harry', title: 'harry' }] });
  const r = rig([login('codex-1', [week(60, 20)], { provider: 'codex' }), hub], { via: VIA });
  assert.equal(r.sw.check().length, 2);
  assert.deepEqual(r.started.map((x) => [x.accountId, x.model]), [['codex-1', undefined], ['magpie', undefined]]);
  assert.equal(r.notices.length, 0);
  assert.doesNotMatch(r.started[0]!.text, /through Magpie/);
});

test('a login with no Magpie pool is said to the person, nothing starts, and it never falls back to the raw login', () => {
  const { sw, started, notices, refreshed, clock } = rig([login('claude-4', [week(95, 20)]), magpie(['group/claude-harry-only[1m]'])], { via: VIA });
  assert.equal(sw.check().length, 1);
  assert.equal(started.length, 0);
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /^claude-4's week is about to go partly unused: about \d+% of its weekly allowance would go unused, as it resets .*\. Nothing was started: claude-4 isn't on Magpie/);
  assert.equal(refreshed.length, 0);
  // Said for that stage, not every half hour.
  clock.advance(30 * 60_000);
  assert.deepEqual(sw.check(), []);
  assert.equal(notices.length, 1);
  assert.equal(started.length, 0);
  // Pressed by hand, the person is told in the app's own error, and nothing starts.
  assert.throws(
    () => sw.findWork('claude-4'),
    (e: unknown) => e instanceof RpcError && e.code === ErrorCode.badParams && /^claude-4 isn't on Magpie/.test(e.message),
  );
  assert.equal(started.length, 0);
});

test('runner.json asking for Magpie and getting it wrong starts nothing, rather than using the raw login', () => {
  const { sw, started, notices } = rig([login('claude-1', [week(60, 20)]), magpie(['group/claude-harry-only[1m]'])], { via: { login: '', pools: {}, problem: 'runner.json hwt.spareWeekVia needs a "login" and "pools", so nothing was started.' } });
  sw.check();
  assert.equal(started.length, 0);
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /Nothing was started: runner\.json hwt\.spareWeekVia needs/);
});

test("a pool that isn't in the model list yet is read for, left unsaid, and started at the next check once it is", () => {
  const { sw, started, notices, refreshed, clock, s } = rig([login('claude-1', [week(60, 20)]), magpie(['group/harry[1m]'])], { via: VIA });
  sw.check();
  assert.equal(started.length, 0);
  assert.equal(notices.length, 0);
  assert.deepEqual(refreshed, ['magpie']);
  // Not read at all yet: the same.
  s.accounts = [login('claude-1', [week(60, 20)]), magpie(undefined)];
  clock.advance(30 * 60_000);
  sw.check();
  assert.equal(started.length, 0);
  assert.deepEqual(refreshed, ['magpie', 'magpie']);
  // Signed out: nothing, and not given up on either.
  s.accounts = [login('claude-1', [week(60, 20)]), { ...magpie(['group/claude-harry-only[1m]']), signedOut: true }];
  clock.advance(30 * 60_000);
  sw.check();
  assert.equal(started.length, 0);
  assert.equal(notices.length, 0);
  // The list has it: it starts, on the pool, and then it is said.
  s.accounts = [login('claude-1', [week(60, 20)]), magpie(['group/harry[1m]', 'group/claude-harry-only[1m]'])];
  clock.advance(30 * 60_000);
  sw.check();
  assert.equal(started.length, 1);
  assert.equal(started[0]!.accountId, 'magpie');
  assert.equal(started[0]!.model, 'group/claude-harry-only[1m]');
  clock.advance(30 * 60_000);
  assert.deepEqual(sw.check(), []);
  assert.equal(started.length, 1);
});

test('Find work for it, through Magpie, starts on the pool; its pool missing from the list asks for a read and says to try again', () => {
  const ok = rig([login('claude-1', [week(70, 120)]), magpie(['group/claude-harry-only[1m]'])], { on: false, via: VIA });
  assert.deepEqual(ok.sw.findWork('claude-1'), { threadId: 't1', started: true });
  assert.equal(ok.started[0]!.accountId, 'magpie');
  assert.equal(ok.started[0]!.model, 'group/claude-harry-only[1m]');
  assert.match(ok.started[0]!.text, /^You pressed Find work for it on claude-1: about \d+% of its weekly allowance would go unused/);
  assert.match(ok.started[0]!.text, /I pressed Find work for it on claude-1 in Usage/);
  // A second press opens the same thread.
  assert.deepEqual(ok.sw.findWork('claude-1'), { threadId: 't1', started: false });
  const late = rig([login('claude-1', [week(70, 120)]), magpie(['group/harry[1m]'])], { on: false, via: VIA });
  assert.throws(
    () => late.sw.findWork('claude-1'),
    (e: unknown) => e instanceof RpcError && e.code === ErrorCode.badParams && /pool group\/claude-harry-only isn't in magpie's model list yet.* Try again in a minute\.$/.test(e.message),
  );
  assert.deepEqual(late.refreshed, ['magpie']);
  assert.equal(late.started.length, 0);
});

test('a stalled suggestion thread is asked again through Magpie, and not at all when its pool is gone', () => {
  const r = rig([login('claude-1', [week(95, 5)]), magpie(['group/claude-harry-only[1m]'])], { via: VIA });
  r.sw.check();
  assert.equal(r.started[0]!.accountId, 'magpie');
  r.stalled.add('t1');
  r.clock.advance(30 * 60_000);
  r.sw.check();
  assert.equal(r.sent.length, 1);
  assert.match(r.sent[0]!.text, /^The first try at this stopped with an error before it could start, so Threadbear is asking again\./);
  assert.match(r.sent[0]!.text, /account "magpie" and model "group\/claude-harry-only\[1m\]"/);
  // Its pool dropped out of the list: not asked on the raw login instead.
  r.s.accounts = [login('claude-1', [week(95, 5)]), magpie(['group/harry[1m]'])];
  r.clock.advance(30 * 60_000);
  r.sw.check();
  assert.equal(r.sent.length, 1);
});

// A thread that began on the raw login (before runner.json asked for Magpie) is told so, not that it
// is on Magpie, and its jobs still go to the pool (review of 20 Dec 2026, finding 1).
test('an open thread that began on the raw login is told so at the last call and at a retry, and its jobs still go to the pool', () => {
  const team: SpareWeekVia = { login: 'magpie', pools: { 'claude-2': 'group/claude-team-only' } };
  const r = rig([login('claude-2', [week(60, 20)]), magpie(['group/claude-team-only[1m]'])]);
  r.sw.check();
  assert.equal(r.started[0]!.accountId, 'claude-2'); // as Mike's, with nothing set
  r.s.where.set('t1', { accountId: 'claude-2' });
  r.s.via = team;
  r.clock.advance(14 * H);
  assert.equal(r.sw.check()[0]?.stage, 'last-call');
  assert.equal(r.started.length, 1);
  assert.equal(r.sent.length, 1);
  const text = r.sent[0]!.text;
  assert.match(text, /The agent in this thread will suggest 2 to 4 jobs that could use it, and ask before starting any\. The jobs it starts run on Magpie, in the pool group\/claude-team-only, which spends only claude-2's allowance\./);
  assert.match(text, /This thread isn't on Magpie \(it began before that was set up, or was moved\), so it has no Executor, instructions or memory, but the jobs are: they run through Magpie on account "magpie", model "group\/claude-team-only\[1m\]"/);
  assert.doesNotMatch(text, /It runs through Magpie: this thread is on account/);
  assert.doesNotMatch(text, /Through Magpie you have Executor/);
  assert.match(text, /create_thread: account "magpie" and model "group\/claude-team-only\[1m\]"/);
  assert.match(text, /6\. Check each job as you start it\./);
  // Find work only takes the person back to it.
  assert.deepEqual(r.sw.findWork('claude-2'), { threadId: 't1', started: false });
  // A thread that really is on the route says it is.
  const here = rig([login('claude-2', [week(60, 20)]), magpie(['group/claude-team-only[1m]'])], { via: team });
  here.sw.check();
  here.s.where.set('t1', { accountId: 'magpie', model: 'group/claude-team-only[1m]' });
  here.clock.advance(14 * H);
  here.sw.check();
  assert.match(here.sent[0]!.text, /It runs through Magpie: this thread is on account "magpie", model "group\/claude-team-only\[1m\]"/);
  assert.doesNotMatch(here.sent[0]!.text, /This thread isn't on Magpie/);
  // One moved to another model since: not on it either.
  here.s.where.set('t1', { accountId: 'magpie', model: 'group/harry[1m]' });
  here.clock.advance(30 * 60_000);
  here.sw.check();
  assert.equal(here.sent.length, 1); // the last call was said already
  // The retry of a stalled first try says the same.
  const stalled = rig([login('claude-2', [week(95, 5)]), magpie(['group/claude-team-only[1m]'])]);
  stalled.sw.check();
  stalled.s.where.set('t1', { accountId: 'claude-2' });
  stalled.s.via = team;
  stalled.stalled.add('t1');
  stalled.clock.advance(30 * 60_000);
  stalled.sw.check();
  assert.equal(stalled.sent.length, 1);
  assert.match(stalled.sent[0]!.text, /^The first try at this stopped with an error before it could start, so Threadbear is asking again\./);
  assert.match(stalled.sent[0]!.text, /The jobs it starts run on Magpie, in the pool group\/claude-team-only/);
  assert.match(stalled.sent[0]!.text, /This thread isn't on Magpie/);
});

// A pool runs Opus alone, so a model's own week can't be spent through it (finding 3).
test("a model's own week alone starts no thread for a login that goes through a pool, and the main week's thread leaves it out", () => {
  const fable = () => login('claude-2', [week(95, 80), week(95, 5, 'weekly_model', 'Weekly Fable')]);
  const viaPool = rig([fable(), magpie(['group/claude-team-only[1m]'])], { via: VIA });
  assert.deepEqual(viaPool.sw.check(), []);
  assert.equal(viaPool.started.length, 0);
  assert.equal(viaPool.notices.length, 0);
  // As Mike's, with nothing set, that week still has its nudge, on the login.
  const plain = rig([fable()]);
  assert.equal(plain.sw.check().length, 1);
  assert.equal(plain.started[0]!.accountId, 'claude-2');
  // A Codex login has no pool, so its model week counts as before.
  const codex = rig([login('codex-1', [week(95, 80), week(95, 5, 'weekly_model', 'Weekly Spark')], { provider: 'codex' }), magpie(['group/claude-team-only[1m]'])], { via: VIA });
  assert.equal(codex.sw.check().length, 1);
  assert.equal(codex.started[0]!.accountId, 'codex-1');
  // With the main week due too, the thread is about that week alone and Fable isn't marked said.
  const both = rig([login('claude-2', [week(60, 20), week(95, 5, 'weekly_model', 'Weekly Fable')]), magpie(['group/claude-team-only[1m]'])], { via: VIA });
  assert.deepEqual(both.sw.check().map((w) => w.window.kind), ['weekly']);
  assert.equal(both.started.length, 1);
  assert.doesNotMatch(both.started[0]!.text, /Fable/);
  // A stalled retry doesn't count it either: the main week resets first with little left, and only
  // Fable's own week has room (the main week doesn't cap it, as it refills before then).
  const retry = rig([login('claude-2', [week(95, 20)]), magpie(['group/claude-team-only[1m]'])], { via: VIA });
  retry.sw.check();
  assert.equal(retry.started.length, 1);
  retry.stalled.add('t1');
  retry.s.accounts = [login('claude-2', [week(10, 3), week(95, 40, 'weekly_model', 'Weekly Fable')]), magpie(['group/claude-team-only[1m]'])];
  retry.clock.advance(30 * 60_000);
  retry.sw.check();
  assert.equal(retry.sent.length, 0);
  // As Mike's, with nothing set, that same room does get the thread asked again.
  const plainRetry = rig([login('claude-2', [week(95, 20)])]);
  plainRetry.sw.check();
  plainRetry.stalled.add('t1');
  plainRetry.s.accounts = [login('claude-2', [week(10, 3), week(95, 40, 'weekly_model', 'Weekly Fable')])];
  plainRetry.clock.advance(30 * 60_000);
  plainRetry.sw.check();
  assert.equal(plainRetry.sent.length, 1);
});

// A notice reaches only an open app, so the warning waits for one (finding 4).
test('a no-pool warning waits for an open app and goes at the next check once there is one', () => {
  const r = rig([login('claude-4', [week(95, 20)]), magpie(['group/claude-harry-only[1m]'])], { via: VIA });
  r.s.connected = false;
  r.sw.check();
  assert.equal(r.notices.length, 0);
  r.clock.advance(30 * 60_000);
  r.sw.check();
  assert.equal(r.notices.length, 0);
  assert.equal(r.started.length, 0);
  r.s.connected = true;
  r.clock.advance(30 * 60_000);
  r.sw.check();
  assert.equal(r.notices.length, 1);
  r.clock.advance(30 * 60_000);
  r.sw.check();
  assert.equal(r.notices.length, 1);
});

// Said at each of the alert's two stages, not once for the week, so a pool added after the first still
// gets the last call (finding 5).
test("a no-pool warning goes once at each of the alert's two stages, and a pool added in between gets its last call", () => {
  const r = rig([login('claude-4', [week(95, 20)]), magpie(['group/claude-harry-only[1m]'])], { via: VIA });
  r.sw.check(); // a day out
  assert.equal(r.notices.length, 1);
  r.clock.advance(13 * H); // 7 hours out: the last call
  r.sw.check();
  assert.equal(r.notices.length, 2);
  assert.match(r.notices[1]!, /^claude-4's week is about to go partly unused: .*Nothing was started: claude-4 isn't on Magpie/);
  r.clock.advance(30 * 60_000);
  r.sw.check();
  assert.equal(r.notices.length, 2);
  assert.equal(r.started.length, 0);
  const late = rig([login('claude-4', [week(95, 20)]), magpie(['group/claude-info-only[1m]'])], { via: VIA });
  late.sw.check();
  assert.equal(late.notices.length, 1);
  late.s.via = { ...VIA, pools: { ...VIA.pools, 'claude-4': 'group/claude-info-only' } };
  late.clock.advance(13 * H);
  late.sw.check();
  assert.equal(late.started.length, 1);
  assert.equal(late.started[0]!.accountId, 'magpie');
  assert.equal(late.started[0]!.model, 'group/claude-info-only[1m]');
  assert.equal(late.notices.length, 1);
});
