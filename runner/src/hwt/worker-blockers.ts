// Correlate reports, never claims, retries or permissions. Workers can only
// discover a per-session MCP outage after the router has started the job.
// What counts as the same outage, what the leader says, and how to turn it
// off: docs/hwt-worker-grouping.md.
import { peekRunnerJson } from '../config.ts';
import type { PersistedEvent } from '../protocol.ts';
import type { Needs } from '../needs.ts';
import type { Runner, ThreadState } from '../runner.ts';
import { EVENT_INBOX_FOLDERS } from './task-icons.ts';

const WINDOW = 15 * 60_000;
const connector = /\bexecutor[-_ ]worker\b/i;
const blocked = /(?:won.t|wouldn.t|can.t|couldn.t|failed to|cannot|unable to) (?:load|list|connect)|(?:load|list|connection|connecting|loading|listing) (?:failed|failure)|loads no tools|tools (?:unavailable|missing|failed)|no tools (?:loaded|available)/i;
const separate = /\b(?:approved?|approval|authori[sz]e|payment|delete|patient|password|verify|consent|resolved|fixed|completed|recovered|succeeded|retried|retrying)\b/i;
type Cause = 'list' | 'connect';
export function evidence(text: string): Cause | undefined {
  // Match the actual named failure list, not a neighbouring server's error
  // or "still connecting" in the same ToolSearch result.
  for (const [label, cause] of [['listing their tools failed', 'list'], ['MCP servers failed to connect', 'connect']] as const) {
    const part = text.split(label)[1]?.split(': ').slice(1).join(': ').split(/\. |\n/)[0];
    if (part?.split(', ').some(name => /^(?:claude\.ai )?executor[-_ ]worker(?:$| \()/i.test(name))) return cause;
  }
  return;
}

// Only the router's automatic, untouched first attempt. A later successful
// discovery, a real tool call or a separate ask disqualifies the report.
function candidate(events: PersistedEvent[], headline: string, needs: Needs) {
  if (events[0]?.type !== 'user.message' || events[0].seq !== 1 || events.filter(e => e.type === 'user.message').length !== 1) return;
  const text = events[0].text;
  const inc = text.match(/\n\[Event Inbox worker run via harry-core router\. [^\n]*?fireId: auto:unclaimed:(inc_\w+)\. Incident: \1\./)?.[1];
  if (!inc || !text.includes('Event Inbox: unclaimed for 6 hours (auto,') || !text.includes(`Item ${inc}:`) || text.includes('\n\n---\n\n')) return;
  if (!connector.test(headline) || !blocked.test(headline) || separate.test(headline) || needs.afterJobs) return;
  if (needs.needs === 'you') {
    const ask = needs.asks?.[0];
    if (!ask || needs.asks?.length !== 1 || !connector.test(ask.action) || ask.links?.length || ask.rule ||
        separate.test([ask.action, ask.why, ...(ask.options ?? []), ...(ask.optionNotes ?? [])].join(' '))) return;
  }
  const searches = new Set<string>();
  let cause: Cause | undefined;
  for (const e of events) {
    if (e.type === 'tool.call') {
      if (e.name === 'ToolSearch') searches.add(e.itemId);
      else if (e.name === 'Bash' && /^sleep \d+(?:; echo (?:ok|done))?(?: # short wait)?$/.test(String((e.input as {command?: string})?.command))) continue;
      else if (e.name !== 'mcp__threadbear__end_turn') return;
    }
    if (e.type === 'tool.result' && searches.has(e.itemId)) {
      if (/mcp__(?:claude_ai_)?executor[_-]worker__/i.test(e.text)) return;
      cause = evidence(e.text) ?? cause;
    }
  }
  return cause ? { inc, cause, symptom: headline.match(blocked)![0] } : undefined;
}

type Hit = NonNullable<ReturnType<typeof candidate>>;
type Vote = 'GROUP' | 'SEPARATE' | undefined;
// Which model answered, for the leader's note (19 Dec review, finding 6).
type Decision = { vote: Vote; by?: 'jev' | 'local' };
// Decision models through the Magpie hub on this server (loopback, no key):
// group/decisions (Jev on OpenRouter) first, then group/decide (local LFM3,
// then Swift). Only the matched diagnostic phrases leave this runner, never
// worker prompts, task names, account names, IDs or message text.
const MAGPIE = 'http://127.0.0.1:3425/v1';
const diagnostic = (h: Hit) => `Executor worker, ${h.cause === 'list' ? 'listing tools failed' : 'connection failed'}, ${h.symptom}`;
const context = (a: Hit, b: Hit) => `Two blocked worker reports on the same runner and login within 15 minutes.\nA: ${diagnostic(a)}\nB: ${diagnostic(b)}`;
type Reply = { answers?: { name?: string; probability?: number }[]; choices?: { message?: { content?: string } }[] };
async function post(path: string, body: unknown, ms: number) {
  const r = await fetch(MAGPIE + path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(ms), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Magpie ${r.status}`);
  return r.json() as Promise<Reply>;
}
async function jev(a: Hit, b: Hit): Promise<Vote> {
  const j = await post('/decisions', { model: 'group/decisions', input: context(a, b), questions: [{ type: 'predicate', name: 'shared',
    instructions: 'True if both reports describe one shared infrastructure blocker rather than independent tool errors or distinct causes.' }] }, 4000);
  const p = j?.answers?.find(x => x.name === 'shared')?.probability;
  if (typeof p !== 'number') throw new Error('no answer');
  return p >= 0.6 ? 'GROUP' : p <= 0.4 ? 'SEPARATE' : undefined;
}
async function local(a: Hit, b: Hit): Promise<Vote> {
  const j = await post('/chat/completions', { model: 'group/decide', temperature: 0, max_tokens: 8,
    messages: [{ role: 'system', content: 'Classify two blocked worker reports. GROUP for one shared infrastructure blocker. SEPARATE for independent tool errors or distinct causes. Answer only GROUP or SEPARATE.' },
      { role: 'user', content: context(a, b) }] }, 6000);
  return String(j?.choices?.[0]?.message?.content ?? '').trim().match(/^(GROUP|SEPARATE)\b/)?.[1] as Vote;
}
async function classify(a: Hit, b: Hit): Promise<Decision> {
  try { return { vote: await jev(a, b), by: 'jev' }; } catch { return { vote: await local(a, b), by: 'local' }; }
}

// On unless runner.json says `"hwt": { "workerGrouping": false }` (19 Dec
// review, finding 6: nothing turned it off short of a code change).
function groupingOn(runner: Runner): boolean {
  try {
    return (peekRunnerJson(runner.cfg.home) as { hwt?: { workerGrouping?: unknown } }).hwt?.workerGrouping !== false;
  } catch {
    return true;
  }
}

// The leader's normal thread record also persists the incident membership.
// `turn` is the leader's report turn, which must still be its last; a record
// from before 20 Dec has `seq` instead, the seq its turn.completed was
// guessed to get (19 Dec review, finding 7).
export type WorkerGroup = { at: number; hit: Hit; ids: string[]; turn?: string; seq?: number; account: string; dir: string };
// A vote asked for one report, and what to do once it's in if the report's
// turn ended first (`late`).
type Request = { group: WorkerGroup; hit: Hit; vote?: Vote; by?: Decision['by']; settled?: true; late?: () => void };
export class WorkerBlockers {
  private votes = new WeakMap<ThreadState, Request>();
  // Reports grouped as their turn ended, counted once runner.ts archives them.
  private joining = new WeakMap<ThreadState, { head: ThreadState; entry: Request }>();
  decide: (a: Hit, b: Hit) => Promise<Vote | Decision> = classify;
  // Start the decision when the agent reports its result. Revalidate all
  // evidence at completion. Never block the runner waiting for a model: a
  // vote still out when the turn ends leaves the report visible, and it's
  // grouped once the vote is in, if everything still holds (19 Dec review,
  // finding 4: a late veto was ignored).
  evaluate(runner: Runner, st: ThreadState, needs: Needs, now: number, prepare = false): string | undefined {
    const { rec, rt } = st;
    const turn = rt.turn;
    const end = turn?.endTurn;
    if (!EVENT_INBOX_FOLDERS.includes(rec.cwd) || rec.lastTurnCompletedSeq || rec.lastSeq > 160 || !idleEnough(st) || !turn || !end ||
        turn.interruptRequested || end.archive || end.snooze || end.waitFor || end.waitForRuns || !groupingOn(runner)) return;
    const hit = candidate(runner.events(rec.id, { limit: 160 }).events, String(end.headline ?? ''), needs);
    if (!hit) return;
    const head = Array.from(runner.threads.values()).find(h => {
      const g = h.rec.workerGroup;
      return g && h !== st && g.hit.cause === hit.cause && g.account === rec.accountId && g.dir === rec.cwd && leads(runner, h, g, now);
    });
    const g = head?.rec.workerGroup;
    if (!head || !g) {
      if (!prepare) rec.workerGroup = { at: now, hit, ids: [hit.inc], turn: turn.turnId, account: rec.accountId, dir: rec.cwd };
      return;
    }
    if (g.ids.includes(hit.inc)) return;
    let entry = this.votes.get(st);
    if (!entry || entry.group !== g || entry.hit.symptom !== hit.symptom) {
      const request: Request = { group: g, hit };
      this.votes.set(st, request);
      const settle = (v: Vote | Decision) => {
        const d: Decision = v && typeof v === 'object' ? v : { vote: v };
        request.vote = d.vote;
        if (d.by) request.by = d.by;
        request.settled = true;
        const late = request.late;
        request.late = undefined;
        try { late?.(); } catch (e) { runner.log.warn('Worker grouping after a late vote failed. Keeping report visible.', { threadId: rec.id, error: String((e as Error)?.message ?? e) }); }
      };
      this.decide(g.hit, hit).then(settle, () => settle(undefined)).catch(() => {});
      entry = request;
    }
    if (prepare) return;
    if (!entry.settled) {
      const request = entry;
      request.late = () => this.late(runner, st, head, request);
      return;
    }
    if (!groups(entry, hit)) return;
    // Counted under the leader once it's put away (archived), not before: a
    // turn that starts first keeps it out (19 Dec review, finding 14).
    this.joining.set(st, { head, entry });
    return head.rec.id;
  }

  // runner.ts, as it archives a report evaluate grouped: the leader counts
  // it now, if it still leads that group.
  archived(runner: Runner, st: ThreadState): void {
    const p = this.joining.get(st);
    this.joining.delete(st);
    if (!p || !st.rec.archivedAt) return;
    const { head, entry } = p;
    const g = entry.group;
    if (runner.threads.get(head.rec.id) !== head || head.rec.workerGroup !== g || !leads(runner, head, g, runner.clock.now()) || g.ids.includes(entry.hit.inc)) return;
    join(runner, head, g, entry.hit, st.rec.id, entry);
  }

  // The vote came in after the report's turn ended, which left it visible.
  // Grouped now only if nothing has moved on: the report still has just the
  // one message and turn and is idle in the inbox, and its leader still
  // leads the same group.
  private late(runner: Runner, st: ThreadState, head: ThreadState, entry: Request): void {
    const { group: g, hit } = entry;
    const { rec, rt } = st;
    if (!groups(entry, hit) || runner.stopping || this.votes.get(st) !== entry || !groupingOn(runner)) return;
    if (runner.threads.get(rec.id) !== st || rt.turn || rec.status !== 'idle' || !idleEnough(st) || !rec.lastTurnCompletedSeq || rec.lastSeq > 160 ||
        rec.accountId !== g.account || rec.cwd !== g.dir || runner.events(rec.id, { limit: 160 }).events.filter(e => e.type === 'user.message').length !== 1) return;
    if (runner.threads.get(head.rec.id) !== head || head.rec.workerGroup !== g || !leads(runner, head, g, runner.clock.now()) || g.ids.includes(hit.inc)) return;
    // Put away first: if that fails, the leader isn't told about it.
    runner.emit(st, groupedNote(head.rec.id));
    runner.update({ threadId: rec.id, archived: true, archivedBy: 'agent', noted: true });
    join(runner, head, g, hit, rec.id, entry);
  }
}
// The grouping's notes, on the report and on its leader, go up to the
// backend (sync.ts toMessageDoc) as a note about an ask settled in another
// thread does (`elsewhere`, the only thing that flag changes), so another
// Mac and the phone show them too. Harry reads harry-core's workers on the
// Mac, through Convex: without it he never saw why a report was put away or
// which tasks a leader stands for (scenarios.test.ts, hwt).
export function groupedNote(leaderId: string) {
  return { type: 'system.note' as const, text: `Same Executor blocker reported in thread ${leaderId}. The Event Inbox task is unchanged.`, elsewhere: true as const };
}
// Exact listing failures have two independent signals even if local
// inference is down. Less precise connection errors need a positive vote.
function groups(entry: Request, hit: Hit) {
  return entry.vote === 'GROUP' || (!entry.vote && hit.cause === 'list');
}
// Whether a thread still leads its group: its first report's turn is its
// last, and it's idle in the inbox inside the window. That turn by its id,
// read from its turn.completed: anything a release emits between the hook
// and turn.completed would put a guessed seq out (19 Dec review, finding 7).
function leads(runner: Runner, h: ThreadState, g: WorkerGroup, now: number) {
  if (!(now >= g.at && now - g.at < WINDOW && h.rec.accountId === g.account && h.rec.cwd === g.dir &&
      !h.rt.turn && h.rec.status === 'idle' && idleEnough(h))) return false;
  const done = h.rec.lastTurnCompletedSeq;
  if (!g.turn) return done === g.seq;
  const e = done ? runner.events(h.rec.id, { afterSeq: done - 1, limit: 1 }).events[0] : undefined;
  return e?.type === 'turn.completed' && e.seq === done && e.turnId === g.turn;
}
// The leader's note, title and count for one more report, saying which
// model voted to group it, if one did (19 Dec review, finding 6).
function join(runner: Runner, head: ThreadState, g: WorkerGroup, hit: Hit, id: string, entry: Request) {
  const n = g.ids.length + 1;
  const who = entry.by === 'jev' ? 'Jev on OpenRouter' : entry.by === 'local' ? 'the local model' : 'a model';
  const decision = entry.vote === 'GROUP' ? `${who} voted to group them` : 'matching tool-list failures';
  runner.emit(head, { type: 'system.note', text: `Same Executor failure, ${n} tasks affected (${decision}). ${hit.inc} is in archived thread ${id}. Each task stays separate in Event Inbox. Any reply here applies only to the original task.`, elsewhere: true });
  head.rec.title = `Executor worker ${hit.cause === 'list' ? 'tools unavailable' : 'connection failed'} · ${n} tasks blocked`;
  head.rec.titleSet = true;
  head.rec.preview = 'One connector failure. Original worker reports are in the archive and tasks remain separate.';
  if (head.rec.startedBy) head.rec.startedBy = { ...head.rec.startedBy, icon: 'hwt:executor' };
  runner.markDirty(head);
  g.ids.push(hit.inc);
}
function idleEnough({ rec, rt }: ThreadState) {
  return !rec.archivedAt && !rec.snoozedUntil && !rec.titleByMike && !rec.queue.length && !rec.interruptedMessages?.length && !rt.deleted && !rt.editing && !rt.approvals.size && !rt.tasks.length && !rec.subagents?.some(a => a.status === 'running');
}
