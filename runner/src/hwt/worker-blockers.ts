// Correlate reports, never claims, retries or permissions. Workers can only
// discover a per-session MCP outage after the router has started the job.
import type { PersistedEvent } from '../protocol.ts';
import type { Needs } from '../needs.ts';
import type { Runner, ThreadState } from '../runner.ts';

const WINDOW = 15 * 60_000;
const workerDir = /^\/home\/harry\/event-inbox-worker(?:-magpie)?$/;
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
    if (!ask || needs.asks?.length !== 1 || !connector.test(ask.action) || ask.links?.length || ask.taskId ||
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
async function classify(a: Hit, b: Hit): Promise<Vote> {
  try { return await jev(a, b); } catch { return local(a, b); }
}

// The leader's normal thread record also persists the incident membership.
export type WorkerGroup = { at: number; hit: Hit; ids: string[]; seq: number; account: string; dir: string };
export class WorkerBlockers {
  private votes = new WeakMap<ThreadState, { group: WorkerGroup; hit: Hit; vote?: Vote }>();
  decide = classify;
  // Start the decision when the agent reports its result. Revalidate all
  // evidence at completion. Never block the runner waiting for a model.
  evaluate(runner: Runner, st: ThreadState, needs: Needs, now: number, prepare = false): string | undefined {
    const { rec, rt } = st;
    const end = rt.turn?.endTurn;
    if (!workerDir.test(rec.cwd) || rec.lastTurnCompletedSeq || rec.lastSeq > 160 || !idleEnough(st) || !end ||
        rt.turn?.interruptRequested || end.archive || end.snooze || end.waitFor || end.waitForRuns) return;
    const hit = candidate(runner.events(rec.id, { limit: 160 }).events, String(end.headline ?? ''), needs);
    if (!hit) return;
    const head = Array.from(runner.threads.values()).find(h => {
      const g = h.rec.workerGroup;
      return g && h !== st && now >= g.at && now - g.at < WINDOW && g.hit.cause === hit.cause &&
        g.account === rec.accountId && g.dir === rec.cwd && h.rec.accountId === g.account && h.rec.cwd === g.dir &&
        h.rec.lastTurnCompletedSeq === g.seq && !h.rt.turn && h.rec.status === 'idle' && idleEnough(h);
    });
    const g = head?.rec.workerGroup;
    if (!head || !g) {
      if (!prepare) rec.workerGroup = { at: now, hit, ids: [hit.inc], seq: rec.lastSeq + 1, account: rec.accountId, dir: rec.cwd };
      return;
    }
    if (g.ids.includes(hit.inc)) return;
    let entry = this.votes.get(st);
    if (!entry || entry.group !== g || entry.hit.symptom !== hit.symptom) {
      const request: {group: WorkerGroup; hit: Hit; vote?: Vote} = { group: g, hit };
      this.votes.set(st, request);
      void this.decide(g.hit, hit).then(v => { request.vote = v; }).catch(() => {});
      entry = request;
    }
    // Exact listing failures have two independent signals even if local
    // inference is down. Less precise connection errors need a positive vote.
    if (prepare || entry.vote === 'SEPARATE' || (!entry.vote && hit.cause !== 'list')) return;
    const n = g.ids.length + 1;
    const decision = entry.vote === 'GROUP' ? 'local model' : 'matching tool-list failures';
    runner.emit(head, { type: 'system.note', text: `Same Executor failure, ${n} tasks affected (${decision}). ${hit.inc} is in archived thread ${rec.id}. Each task stays separate in Event Inbox. Any reply here applies only to the original task.` });
    head.rec.title = `Executor worker ${hit.cause === 'list' ? 'tools unavailable' : 'connection failed'} · ${n} tasks blocked`;
    head.rec.titleSet = true;
    head.rec.preview = 'One connector failure. Original worker reports are in the archive and tasks remain separate.';
    if (head.rec.startedBy) head.rec.startedBy = { ...head.rec.startedBy, icon: 'hwt:executor' };
    runner.markDirty(head);
    g.ids.push(hit.inc);
    return head.rec.id;
  }
}
function idleEnough({ rec, rt }: ThreadState) {
  return !rec.archivedAt && !rec.snoozedUntil && !rec.titleByMike && !rec.queue.length && !rec.interruptedMessages?.length && !rt.deleted && !rt.editing && !rt.approvals.size && !rt.tasks.length && !rec.subagents?.some(a => a.status === 'running');
}
