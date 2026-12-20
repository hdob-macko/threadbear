// hwt: scenarios for our fork's own features (heyWebTeam), run by
// scenarios.test.ts. Each reads what a thread shows the three ways that file
// compares (helpers/routes.ts): on the runner that has the thread, on another
// Mac through Convex (relay.ts), and on the phone and the website
// (convex/phone.ts). routes.ts's threeWays reads the one thread each play
// starts; ours need threads of their own (Event Inbox workers' reports, a
// thread an agent on another runner messaged), so these play with the
// harness in hand and read whichever thread they ask about. All of it is
// here rather than in routes.ts or scenario-list.ts, so Mike's changes there
// merge cleanly.
//
// The 19 Dec 2026 review found none of these had a scenario: the
// worker-outage leader's note and title (docs/hwt-worker-grouping.md), the
// reply passed back "where this thread messaged it", the line on a sent
// message saying a reply comes back, and the note that nothing holds the
// messaged thread back (docs/hwt-messaged-replies.md).
import assert from 'node:assert/strict';
import { playInto, type Play } from './routes.ts';
import { call, load, memoryBackend } from './convex-memory.ts';
import type { makeHarness } from './fakes.ts';
import { Relay } from '../../src/relay.ts';
import { ThreadIndex, type RemoteThread, type RemoteThreads } from '../../src/thread-index.ts';
import { nullLogger } from '../../src/log.ts';
import { AGENT_MESSAGE_PREFIX } from '../../src/protocol.ts';
import { phoneCommands } from '../../src/handover.ts';
import { FAR_REPORT, farReportText } from '../../src/far-reports.ts';
import { HWT_NOT_HELD, hwtSayNotHeld } from '../../src/hwt/not-held.ts';
import { EVENT_INBOX_FOLDERS, setThreadTaskIcon } from '../../src/hwt/task-icons.ts';

type Harness = ReturnType<typeof makeHarness>;
// What these read of an event and of the phone's row for a thread.
type EventRow = { type: string; text?: unknown };
type PhoneRow = { title: string; view?: string; archivedAt?: string; startedBy?: { label?: string; icon?: string } };
// What a play can do besides drive its thread: let the runner's sync write
// what has changed (its timers run on the fake clock), and read the row
// another Mac lists a thread by.
type Mid = { settle(): Promise<void>; listed(id: string): Promise<RemoteThread | undefined> };

const OWNER = 'owner-key';
const TOKEN = 'phone-token';
const RUNNER = 'core0000001';
// The other Mac that lists this runner's threads.
const OTHER_MAC = 'mac00000002';

// What a person sees of one thread on one route: its row (title, task icon,
// who started it, whether it's archived) and what's in it (messages, then notes).
export type Seen = {
  title: string;
  icon: string | null;
  byline: string | null;
  archived: boolean;
  messages: { role: 'user' | 'assistant'; text: string }[];
  notes: string[];
};

// Plays one thread as playInto does (`p` drives it, `threadId` is it), with
// the harness to set up any others, on a runner called `name`; then reads a
// thread by its id here, through Convex as another Mac does, and as the phone does.
async function hwtWays(play: (p: Play, h: Harness, threadId: string, mid: Mid) => void | Promise<void>, name = 'harry-core') {
  process.env.RUNNER_KEY = OWNER;
  delete process.env.RUNNER_KEY_NEXT;
  process.env.CONVEX_SITE_URL = 'https://site.example';
  const b = memoryBackend();
  const mods: Record<string, ReturnType<typeof load>> = { sync: load('sync'), relay: load('relay'), phone: load('phone') };
  const refused: string[] = [];
  // One function at a time, as a deployment runs them (routes.ts threeWays).
  let last: Promise<unknown> = Promise.resolve();
  const post = (_kind: string, fn: string, args: Record<string, unknown>) => {
    const [m, f] = fn.split(':');
    const func = mods[m!]?.[f!];
    const run = last.then(async () => {
      if (!func) throw new Error(`hwt-scenarios: no backend function ${fn}`);
      try {
        return await call(b.ctx, func, args);
      } catch (e) {
        refused.push(`${fn}: ${String((e as Error)?.message ?? e)}`);
        throw e;
      }
    });
    last = run.catch(() => {});
    return run;
  };
  let h!: Harness;
  // What another Mac's sidebar lists: that Mac's own thread index
  // (thread-index.ts), reading the backend as a current one does (the other
  // runners, then their rows changed since, sync:otherRunnersList and
  // sync:threadIndexSince), with its handling of deleted rows. Its writes of
  // its own (empty) list go nowhere.
  const otherMacLists = async (): Promise<RemoteThreads> => {
    const answers: Promise<unknown>[] = [];
    // A read that fails only gets logged there, and the index keeps the rows
    // it had: the scenario would pass on those, so any failure fails it.
    const failed: string[] = [];
    const index = new ThreadIndex({
      post: async () => null,
      subscribe: (fn, args, onUpdate, onError) => {
        answers.push(
          post('query', fn, args).then(onUpdate, (e: Error) => {
            failed.push(`${fn}: ${e.message}`);
            onError(e);
          }),
        );
        return () => {};
      },
      key: OWNER,
      runnerId: OTHER_MAC,
      home: h.home,
      host: { list: () => [], onNotification: () => () => {} },
      clock: h.clock,
      log: nullLogger,
      takesStartedBy: () => true,
      takesSince: () => true,
    });
    index.start();
    // Each answer can ask again: the runners, then their rows, then from the newest.
    for (let i = 0; i < answers.length; i++) await answers[i];
    const listed = index.current();
    index.stop();
    assert.deepEqual(failed, [], "another Mac's reads of the backend didn't all answer");
    return listed;
  };
  const mid: Mid = {
    // As playInto does at the end, for the sidebar index's own timer.
    settle: async () => {
      for (let i = 0; i < 5; i++) {
        h.clock.advance(1500);
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    listed: async (id) => (await otherMacLists()).threads.find((r) => r.threadId === id),
  };
  const { sync, ids } = await playInto(post as never, { key: OWNER, runnerId: RUNNER, name }, [(p) => play(p, h, [...h.runner.threads.keys()].at(-1)!, mid)], undefined, (made) => {
    h = made;
    return {};
  });
  const { sha256 } = load('lib') as { sha256: (s: string) => Promise<string> };
  await b.ctx.db.insert('tokens', { hash: await sha256(TOKEN), name: 'iphone', kind: 'phone', expiresAt: Date.now() + 1e9, createdAt: Date.now() });

  const here = (id: string): Seen => {
    const t = h.runner.get(id);
    const events = h.runner.events(id, {}).events as unknown as EventRow[];
    return { title: t.title, icon: t.startedBy?.icon ?? null, byline: t.startedBy?.label ?? null, archived: Boolean(t.archivedAt), messages: messagesOf(events), notes: notesOf(events) };
  };
  // The row that Mac lists the thread by, and what opening it there shows,
  // through the relay as the Mac app reads it, with that list as its own.
  const viaRelay = async (id: string): Promise<Seen> => {
    const listed = await otherMacLists();
    const row = listed.threads.find((r) => r.threadId === id);
    assert.ok(row, `another Mac doesn't list thread ${id}`);
    const at = new Date(h.clock.now()).toISOString();
    const relay = new Relay({
      source: () => ({ key: OWNER, post: post as never, apiVersion: 999, download: async () => new Uint8Array() }),
      remote: () => ({ runners: [{ id: RUNNER, name, online: true, lastSeenAt: at }], threads: [row] }),
      subscribed: () => false,
      publish: () => {},
      clock: h.clock,
      log: nullLogger,
    });
    // A turn's end is held back until that runner's row has said so for 4 s.
    await relay.call(id, 'threads.events', { threadId: id });
    h.clock.advance(5000);
    const { events } = (await relay.call(id, 'threads.events', { threadId: id })) as { events: EventRow[] };
    return { title: row.title, icon: row.startedBy?.icon ?? null, byline: row.startedBy?.label ?? null, archived: Boolean(row.archivedAt), messages: messagesOf(events), notes: notesOf(events) };
  };
  // The phone and the website: the thread's row (phone:thread), and its
  // messages as they read them, from the page (phone:messages, with tool rows
  // and notes, as the iPhone app asks), not phone:thread's own copy.
  const viaPhone = async (id: string): Promise<Seen> => {
    const { thread } = (await call(b.ctx, mods.phone!.thread!, { token: TOKEN, threadId: id })) as { thread: PhoneRow };
    const page = (await call(b.ctx, mods.phone!.messages!, { token: TOKEN, threadId: id, tools: true, notes: true })) as { messages: { role: string; text: string }[]; hasMore: boolean };
    assert.equal(page.hasMore, false, 'the whole thread on one page');
    return {
      title: thread.title,
      icon: thread.startedBy?.icon ?? null,
      byline: thread.startedBy?.label ?? null,
      archived: thread.view === 'archived' || Boolean(thread.archivedAt),
      messages: page.messages.flatMap((m) => (m.role === 'user' || m.role === 'assistant' ? [{ role: m.role, text: m.text }] : [])),
      notes: page.messages.filter((m) => m.role === 'note').map((m) => m.text),
    };
  };
  // And nothing the reads asked of the backend was turned down along the way.
  const ways = async (id: string) => {
    const seen = { here: here(id), relay: await viaRelay(id), phone: await viaPhone(id) };
    assert.deepEqual(refused, [], 'the backend turned down a read');
    return seen;
  };
  return { h, refused, threadId: ids[0]!, ways, stop: () => sync.stop() };
}

// Harry's messages and the agent's words, in order; tool rows left out.
function messagesOf(events: EventRow[]): Seen['messages'] {
  return events.filter((e) => e.type === 'user.message' || e.type === 'assistant.text').map((e) => ({ role: e.type === 'user.message' ? ('user' as const) : ('assistant' as const), text: String(e.text ?? '') }));
}

// Every note, as its words: here that's every one the Mac draws, so a note
// that never goes up shows as missing on the other two.
function notesOf(events: EventRow[]): string[] {
  return events.filter((e) => e.type === 'system.note').map((e) => String(e.text));
}

const ROUTES = [
  ['another Mac (through Convex)', 'relay'],
  ['the phone and website', 'phone'],
] as const;

// The same messages, and these notes, everywhere; the row as `row` says, everywhere.
function sameEverywhere(ways: Record<'here' | 'relay' | 'phone', Seen>, want: { notes?: string[]; row?: Partial<Pick<Seen, 'title' | 'icon' | 'byline' | 'archived'>> }, what: string): void {
  for (const note of want.notes ?? []) assert.ok(ways.here.notes.includes(note), `${what}: the note isn't here either: ${note}\nHere: ${JSON.stringify(ways.here.notes)}`);
  for (const [route, key] of ROUTES) {
    const seen = ways[key];
    assert.deepEqual(seen.messages, ways.here.messages, `${what}: the messages differ on ${route}`);
    for (const note of want.notes ?? []) assert.ok(seen.notes.includes(note), `${what}: ${route} doesn't show the note "${note}"\nIt shows: ${JSON.stringify(seen.notes)}`);
  }
  for (const [field, value] of Object.entries(want.row ?? {}) as [keyof Seen, unknown][]) {
    assert.deepEqual(ways.here[field], value, `${what}: ${field} here`);
    for (const [route, key] of ROUTES) assert.deepEqual(ways[key][field], value, `${what}: ${field} on ${route}`);
  }
}

// ---- messaged from another runner (docs/hwt-messaged-replies.md) -----------

const ASKER = 'c0ffee01-aaaa-4bbb-8ccc-000000000001';
const MESSAGED = 'fa05eeee-0000-4000-8000-000000000002';
// What the Mac's send_message sends a thread on another runner when its watch
// is made (threadbear-mcp.ts): the sender's line, the words, then the line
// saying the reply comes back.
const ASKED = `${AGENT_MESSAGE_PREFIX}"Ask about runners" (${ASKER.slice(0, 8)})]\n\nIs harry-main a runner?\n\n[Your reply as this turn ends is passed back to that thread by the main Mac, so put your answer in your reply.]`;

// On the runner that has the thread: the relay's send command, an agent's
// (sync.ts apply: notOwner, its ceiling), through the hook main.ts wraps the
// phone and relay commands with, which says nothing holds the thread back.
// The ceiling is a Full sender's (send_message counts another runner's thread
// as Full); a lower one into a thread with more access isn't passed to its
// agent at all.
async function messagedFromAnotherRunner(): Promise<void> {
  const w = await hwtWays(async (p, h, id) => {
    p.say('Ready.');
    p.endTurn({ needs: 'nothing' });
    await hwtSayNotHeld(h.runner, phoneCommands(h.runner)).send(id, ASKED, [], { notOwner: true, ceiling: 'full' });
    h.adapter.last.init();
    p.say('Yes: harry-main runs a runner of its own.');
    p.endTurn({ needs: 'nothing' });
  });
  try {
    assert.deepEqual(w.refused, [], 'the backend took everything the runner sent');
    const ways = await w.ways(w.threadId);
    assert.ok(ways.here.messages.some((m) => m.role === 'user' && m.text === ASKED), 'the message as it was sent, its reply line too');
    // Word for word: the main Mac compares it so (far-reports.ts readHolds).
    sameEverywhere(ways, { notes: [HWT_NOT_HELD] }, 'the messaged thread');
  } finally {
    await w.stop();
  }
}

// On the Mac: once the messaged thread's turn has ended there, far-reports.ts
// passes its reply to the thread that sent the message, as main.ts's deliver does.
async function replyPassedBack(): Promise<void> {
  const reply = 'Yes: harry-main runs a runner of its own.';
  const text = farReportText({ title: 'Runner check', threadId: MESSAGED, runnerName: 'harry-core', reply, messaged: true });
  const w = await hwtWays(async (p, h, id) => {
    p.say('Asked harry-core; its reply comes back here.');
    p.endTurn({ needs: 'nothing' });
    h.runner.send(id, text, [], { queue: true, ceiling: 'full' });
    h.adapter.last.init();
    p.say('harry-main is a runner. Noted.');
    p.endTurn({ needs: 'nothing' });
  }, 'macbook');
  try {
    assert.deepEqual(w.refused, [], 'the backend took everything the runner sent');
    assert.match(text, FAR_REPORT, 'read as a report from another runner, not a message from a thread here (runner.ts noteFromThread)');
    assert.match(text, /\n\nFrom harry-core, where this thread messaged it\. /);
    const ways = await w.ways(w.threadId);
    assert.ok(ways.here.messages.some((m) => m.role === 'user' && m.text === text), 'passed back as it was written');
    sameEverywhere(ways, {}, 'the thread that sent the message');
  } finally {
    await w.stop();
  }
}

// ---- Event Inbox worker outages (docs/hwt-worker-grouping.md) --------------

// An Event Inbox worker's report of the Executor worker's tools failing to
// list, as the router starts one (tb new --task-icon, --from "Event Inbox")
// and as hwt-worker-blockers.test.ts plays it.
async function workerReport(h: Harness, n: string): Promise<string> {
  const text = `Event Inbox: synthetic ${n}\n\n[Event Inbox worker run via harry-core router. Backend: Magpie. fireId: auto:unclaimed:inc_${n}. Incident: inc_${n}.]\n\nEvent Inbox: unclaimed for 6 hours (auto, test). Item inc_${n}: synthetic`;
  const { thread } = h.runner.create({ text, accountId: 'claude-main', startedBy: { kind: 'tool', label: 'Event Inbox', icon: 'hwt:event-inbox' } });
  h.runner.threads.get(thread.id)!.rec.cwd = EVENT_INBOX_FOLDERS[1]!;
  const s = h.adapter.last;
  s.init();
  const call = (itemId: string, toolName: string, input: Record<string, unknown> = {}) => s.out({ kind: 'event', event: { type: 'tool.call', itemId, name: toolName, kind: 'mcp', title: toolName, input } });
  const result = (itemId: string, out: string) => s.out({ kind: 'event', event: { type: 'tool.result', itemId, ok: true, text: out, truncated: false, images: [] } });
  call('search', 'ToolSearch');
  result('search', 'These MCP servers are connected, but listing their tools failed, so their tools are unavailable for now: claude.ai Executor worker. Treat this as a failure to load their tools.');
  s.text('words', 'Blocked.');
  call('end', 'mcp__threadbear__end_turn', { needs: 'you', headline: "Blocked: Executor worker connector won't load its tools", asks: [{ action: 'Executor worker tools unavailable. Retry?' }] });
  result('end', 'Noted: this thread needs you.');
  await Promise.resolve();
  s.result('completed');
  return thread.id;
}

async function workerOutageGrouped(): Promise<void> {
  let leader = '';
  let grouped = '';
  const w = await hwtWays(async (p, h) => {
    p.say('Ready.');
    p.endTurn({ needs: 'nothing' });
    // Jev's vote, without asking Magpie on this Mac.
    h.runner.workerBlockers.decide = async () => ({ vote: 'GROUP', by: 'jev' });
    leader = await workerReport(h, 'first');
    grouped = await workerReport(h, 'second');
  });
  try {
    assert.deepEqual(w.refused, [], 'the backend took everything the runner sent');
    const note = `Same Executor failure, 2 tasks affected (Jev on OpenRouter voted to group them). inc_second is in archived thread ${grouped}. Each task stays separate in Event Inbox. Any reply here applies only to the original task.`;
    sameEverywhere(await w.ways(leader), { notes: [note], row: { title: 'Executor worker tools unavailable · 2 tasks blocked', icon: 'hwt:executor', archived: false } }, 'the leader');
    sameEverywhere(await w.ways(grouped), { notes: [`Same Executor blocker reported in thread ${leader}. The Event Inbox task is unchanged.`], row: { icon: 'hwt:event-inbox', archived: true } }, 'the report put away under it');
  } finally {
    await w.stop();
  }
}

// ---- a task icon cleared (docs/hwt-task-icons.md) ---------------------------

// On a thread with no byline of its own, as one Harry started: a task icon
// set (as `tb icon` does) needs a stand-in byline to live in, and cleared,
// it takes that with it. Once the other Mac has had the icon, no route may
// still show it or "Started by Task": their rows must lose the byline, not
// keep the one they had.
async function taskIconCleared(): Promise<void> {
  let before: { icon: string | null; byline: string | null } | undefined;
  const w = await hwtWays(async (p, h, id, mid) => {
    p.say('Done.');
    p.endTurn({ needs: 'nothing' });
    setThreadTaskIcon(h.runner, id, 'make');
    await mid.settle();
    const row = await mid.listed(id);
    before = { icon: row?.startedBy?.icon ?? null, byline: row?.startedBy?.label ?? null };
    setThreadTaskIcon(h.runner, id, '');
  }, 'macbook');
  try {
    assert.deepEqual(w.refused, [], 'the backend took everything the runner sent');
    assert.deepEqual(before, { icon: 'hwt:make', byline: 'Task' }, 'another Mac had the icon, on its stand-in byline, before it was cleared');
    sameEverywhere(await w.ways(w.threadId), { row: { icon: null, byline: null } }, 'the thread whose task icon was cleared');
  } finally {
    await w.stop();
  }
}

export const HWT_SCENARIOS: { name: string; run: () => Promise<void> }[] = [
  { name: "an agent's message from another runner, with its reply line, and the note that nothing holds the thread back", run: messagedFromAnotherRunner },
  { name: 'a reply passed back from a thread an agent here messaged on another runner', run: replyPassedBack },
  { name: "the leader of grouped Event Inbox worker reports: its title, icon and note, and the report put away under it with its own", run: workerOutageGrouped },
  { name: 'a task icon set and cleared on a thread with no byline of its own leaves none behind', run: taskIconCleared },
];
