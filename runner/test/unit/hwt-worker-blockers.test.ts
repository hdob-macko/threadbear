import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeHarness } from '../helpers/fakes.ts';
import { evidence } from '../../src/hwt/worker-blockers.ts';

const failure = 'These MCP servers are connected, but listing their tools failed, so their tools are unavailable for now: claude.ai Executor worker. Treat this as a failure to load their tools.';
const headline = "Blocked: Executor worker connector won't load its tools";
const dir = '/home/harry/event-inbox-worker-magpie';
function fixture(vote: 'GROUP' | 'SEPARATE' | undefined = 'GROUP') {
  const h = makeHarness();
  let calls = 0;
  h.runner.workerBlockers.decide = async () => { calls++; return vote; };
  async function report(id: string, opt: {manual?: boolean; other?: boolean; cwd?: string; approval?: boolean; worked?: boolean; recovered?: boolean; error?: string; title?: string} = {}) {
    const text = `Event Inbox: synthetic ${id}\n\n[Event Inbox worker run via harry-core router. Backend: Magpie. fireId: ${opt.manual ? 'manual' : 'auto:unclaimed'}:inc_${id}. Incident: inc_${id}.]\n\nEvent Inbox: unclaimed for 6 hours (auto, test). Item inc_${id}: synthetic`;
    const { thread } = h.runner.create({ text, accountId: 'claude-main' });
    const st = h.runner.threads.get(thread.id)!;
    const s = h.adapter.last;
    s.init();
    st.rec.cwd = opt.cwd ?? (opt.other ? '/home/harry/event-inbox-worker' : dir);
    const call = (itemId: string, name: string, input: Record<string,unknown> = {}) => s.out({kind:'event',event:{type:'tool.call',itemId,name,kind:'mcp',title:name,input}});
    const result = (itemId: string, text: string) => s.out({kind:'event',event:{type:'tool.result',itemId,ok:true,text,truncated:false,images:[]}});
    call('search','ToolSearch'); result('search',opt.error ?? failure);
    if (opt.worked) call('claim','mcp__claude_ai_Executor_worker__call');
    if (opt.recovered) { call('again','ToolSearch'); result('again','mcp__claude_ai_Executor_worker__search'); }
    s.text('words','Blocked.');
    call('end','mcp__threadbear__end_turn',{needs:'you',headline:opt.title ?? headline,asks:[{action:opt.approval?'Approve this payment for Executor worker':'Executor worker tools unavailable. Retry?'}]});
    result('end','Noted: this thread needs you.');
    await Promise.resolve();
    s.result('completed');
    return thread.id;
  }
  return {h,report,calls:()=>calls};
}

test('one visible report from ten blocked workers, with all original thread IDs', async () => {
  const {h,report,calls} = fixture();
  const head = await report('first');
  for(let i=1;i<10;i++) {
    const id = await report(String(i));
    assert.ok(h.runner.get(id).archivedAt);
    assert.equal(h.events(id).find(e=>e.type==='turn.completed').needs,'nothing');
    assert.ok(h.events(head).some(e=>e.type==='system.note' && e.text.includes(id)));
  }
  assert.equal(calls(),9);
  assert.equal(h.runner.list().length,1);
  assert.match(h.runner.get(head).title,/10 tasks blocked/);
  assert.equal(h.runner.get(head).needsYou,true);
});
test('unrelated work, separate decisions, successful discovery, manual jobs and later incidents remain visible', async () => {
  const {h,report} = fixture();
  const head = await report('first');
  for (const [i,opt] of [{manual:true},{approval:true},{other:true},{worked:true},{recovered:true},{error:'Some servers are still connecting: Executor worker.'},{title:'Executor worker fixed.'}].entries()) {
    assert.ok(!h.runner.get(await report(String(i),opt)).archivedAt);
  }
  h.clock.advance(16*60_000);
  const later=await report('later');
  assert.ok(!h.runner.get(later).archivedAt);
  h.runner.update({threadId:later,archived:true});
  assert.ok(!h.runner.get(await report('new')).archivedAt);
  assert.ok(!h.runner.get(head).archivedAt);
});
test('model veto keeps the second report visible, exact evidence survives unavailable inference', async () => {
  const {h,report,calls} = fixture('SEPARATE');
  await report('a'); assert.ok(!h.runner.get(await report('b')).archivedAt); assert.equal(calls(),1);
  h.runner.workerBlockers.decide=async()=>{throw Error('offline');};
  assert.ok(h.runner.get(await report('c')).archivedAt);
  assert.equal(evidence('Still connecting: Executor worker. MCP servers failed to connect: different.'),undefined);
});

// 19 Dec 2026 review, finding 4: the vote is an HTTP call (Jev, then the local
// model) racing the worker's last reply. One still out as the turn ends
// leaves the report visible; it's acted on once it's in.
type Answer = 'GROUP' | 'SEPARATE' | undefined;
function later() {
  let answer!: (v: Answer) => void;
  let fail!: (e: Error) => void;
  const vote = new Promise<Answer>((res, rej) => { answer = res; fail = rej; });
  return { vote, answer, fail };
}
const settle = () => new Promise(r => setImmediate(r));

test('a vote in after the turn ends: a late veto keeps the report, a late group archives it', async () => {
  const {h,report} = fixture();
  const head = await report('first');
  let v = later();
  h.runner.workerBlockers.decide = () => v.vote;
  const b = await report('b');
  assert.ok(!h.runner.get(b).archivedAt, 'visible while the vote is out');
  v.answer('SEPARATE');
  await settle();
  assert.ok(!h.runner.get(b).archivedAt);
  assert.doesNotMatch(h.runner.get(head).title, /tasks blocked/);

  v = later();
  h.runner.workerBlockers.decide = () => v.vote;
  const c = await report('c');
  assert.ok(!h.runner.get(c).archivedAt, 'visible while the vote is out');
  v.answer('GROUP');
  await settle();
  assert.ok(h.runner.get(c).archivedAt);
  assert.match(h.runner.get(head).title, /2 tasks blocked/);
  assert.ok(h.events(head).some(e => e.type === 'system.note' && e.text.includes(c) && e.text.includes('(a model voted to group them)')));
  assert.ok(h.events(c).some(e => e.type === 'system.note' && e.text.includes(`reported in thread ${head}`)));

  // Inference down, and only found out late: exact tool-list evidence still groups.
  v = later();
  h.runner.workerBlockers.decide = () => v.vote;
  const d = await report('d');
  assert.ok(!h.runner.get(d).archivedAt);
  v.fail(new Error('offline'));
  await settle();
  assert.ok(h.runner.get(d).archivedAt);
  assert.match(h.runner.get(head).title, /3 tasks blocked/);
});

test('a late group leaves a report that has moved on since its turn ended', async () => {
  const {h,report} = fixture();
  const head = await report('first');
  const v = later();
  h.runner.workerBlockers.decide = () => v.vote;
  const b = await report('b');
  // Harry renamed it before the vote came in.
  h.runner.update({threadId:b,title:'Look at this one'});
  v.answer('GROUP');
  await settle();
  assert.ok(!h.runner.get(b).archivedAt);
  assert.doesNotMatch(h.runner.get(head).title, /tasks blocked/);
  assert.ok(!h.events(head).some(e => e.type === 'system.note' && e.text.includes(b)));
});

// 19 Dec 2026 review, finding 6: no off switch, and the note called any
// vote the local model's though Jev on OpenRouter answers first.
test("runner.json's hwt.workerGrouping false leaves every report visible", async () => {
  const {h,report,calls} = fixture();
  fs.writeFileSync(path.join(h.runner.cfg.home, 'runner.json'), JSON.stringify({ hwt: { workerGrouping: false } }));
  await report('first');
  assert.ok(!h.runner.get(await report('b')).archivedAt);
  assert.equal(calls(), 0, 'no model asked');
  assert.equal(h.runner.list().length, 2);
});

test("the leader's note says which model voted to group a report", async () => {
  for (const [by, words] of [['jev', 'Jev on OpenRouter voted to group them'], ['local', 'the local model voted to group them']] as const) {
    const {h,report} = fixture();
    h.runner.workerBlockers.decide = async () => ({ vote: 'GROUP', by });
    const head = await report('first');
    const b = await report('b');
    assert.ok(h.runner.get(b).archivedAt);
    assert.ok(h.events(head).some(e => e.type === 'system.note' && e.text.includes(b) && e.text.includes(`(${words})`)), words);
  }
});

// Finding 7: the leader's turn was a guess at the seq its turn.completed
// would get, so anything emitted between the hook and it stopped grouping.
test('grouping holds when something is said between the report and its turn ending', async () => {
  const {h,report} = fixture();
  const wb = h.runner.workerBlockers;
  const evaluate = wb.evaluate.bind(wb);
  wb.evaluate = (runner, st, needs, now, prepare) => {
    const r = evaluate(runner, st, needs, now, prepare);
    if (!prepare) runner.emit(st, { type: 'system.note', text: 'Something a later release says here.' });
    return r;
  };
  const head = await report('first');
  assert.ok(h.runner.get(await report('b')).archivedAt);
  assert.match(h.runner.get(head).title, /2 tasks blocked/);
});

// Finding 14: the leader said a report was in an archived thread before
// the archive, which a card still open (or a queued message) stops.
test("a grouped report that isn't put away isn't counted by its leader", async () => {
  const {h,report} = fixture();
  const wb = h.runner.workerBlockers;
  const evaluate = wb.evaluate.bind(wb);
  let hold = false;
  wb.evaluate = (runner, st, needs, now, prepare) => {
    const r = evaluate(runner, st, needs, now, prepare);
    // A card that outlives the turn keeps it from being archived.
    if (!prepare && r && hold) st.rt.approvals.set('card', {} as never);
    return r;
  };
  const head = await report('first');
  hold = true;
  const b = await report('b');
  assert.ok(!h.runner.get(b).archivedAt);
  assert.ok(!h.events(head).some(e => e.type === 'system.note' && e.text.includes(b)));
  assert.doesNotMatch(h.runner.get(head).title, /tasks blocked/);
  h.runner.threads.get(b)!.rt.approvals.clear();
  hold = false;
  // The next one is counted as the second.
  const c = await report('c');
  assert.ok(h.runner.get(c).archivedAt);
  assert.match(h.runner.get(head).title, /2 tasks blocked/);
});

// The review's test gaps: only worker folders, and a leader Harry has taken
// up stops collecting.
test('reports outside the worker folders are never grouped, and no model is asked', async () => {
  const {h,report,calls} = fixture();
  const elsewhere = '/Users/harryobrien/Projects/ghc/some-repo';
  const first = await report('first', { cwd: elsewhere });
  assert.ok(!h.runner.get(await report('b', { cwd: elsewhere })).archivedAt);
  assert.equal(calls(), 0);
  assert.equal(h.runner.threads.get(first)!.rec.workerGroup, undefined);
});

test('a leader Harry renamed or replied to stops collecting reports', async () => {
  {
    const {h,report} = fixture();
    const head = await report('first');
    h.runner.update({ threadId: head, title: 'Mine now' });
    assert.ok(!h.runner.get(await report('b')).archivedAt);
    assert.equal(h.runner.get(head).title, 'Mine now');
  }
  {
    const {h,report} = fixture();
    const head = await report('first');
    const session = h.adapter.last;
    h.runner.send(head, 'Looking at it now.');
    await new Promise(r => setImmediate(r));
    session.text('ok', 'Thanks.');
    session.result('completed');
    await new Promise(r => setImmediate(r));
    assert.equal(h.runner.get(head).status, 'idle', 'its reply turn ended');
    assert.ok(!h.runner.get(await report('b')).archivedAt);
    assert.doesNotMatch(h.runner.get(head).title, /tasks blocked/);
  }
});
