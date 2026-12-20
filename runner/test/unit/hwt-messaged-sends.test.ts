// hwt: send_message to another runner's thread from the Mac, which watches it
// for the reply (far-reports.ts addMessaged). 19 Dec review, findings 8 and
// 14: a second sender wasn't told its reply goes elsewhere, a failed watch
// left no trace, and any whole id not found here was said to get its reply
// passed back by the main Mac.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHarness } from '../helpers/fakes.ts';
import { buildThreadbearTools, type RemoteControl } from '../../src/threadbear-mcp.ts';
import { AGENT_MESSAGE_PREFIX } from '../../src/protocol.ts';
import { primaryRemote } from '../../src/handover.ts';
import type { RemoteThreads } from '../../src/thread-index.ts';

const FAR = 'ba5bb5ec-15bf-4382-9812-2b0fe15f4087';
const OTHER = 'c0ffee01-aaaa-4bbb-8ccc-000000000001';
const HINT = /Your reply as this turn ends is passed back/;

// primary: the other runners' threads through the primary runner's link
// (handover.ts primaryRemote), the remote control main.ts gives a draining
// runner's tools; `link` keeps each call passed on to the primary.
function setup(opts: { watchReply?: RemoteControl['watchReply']; failSend?: boolean; first?: string; primary?: true } = {}) {
  const h = makeHarness();
  const { thread: me } = h.runner.create({ text: opts.first ?? 'Ask the cloud box', accountId: 'claude-3' });
  h.adapter.last.init();
  const at = '2026-10-26T11:00:00.000Z';
  const list: RemoteThreads = {
    runners: [{ id: 'cloud', name: 'Cloud', online: true, lastSeenAt: at }],
    threads: [{ runnerId: 'cloud', threadId: FAR, title: 'Rust port', cwd: '/root', accountId: 'claude-main', provider: 'claude', status: 'idle', needsYou: false, unread: false, preview: '', createdAt: at, lastActivityAt: at }],
  };
  const sent: string[] = [];
  const link: { method: string; params: Record<string, unknown> }[] = [];
  const remote: RemoteControl = opts.primary
    ? primaryRemote({
        call: async <T,>(method: string, p?: unknown) => {
          if (method === 'remoteThreads.list') return list as T;
          link.push({ method, params: (p ?? {}) as Record<string, unknown> });
          return {} as T;
        },
      })
    : {
        list: async () => list,
        call: async (_id, _method, p) => {
          if (opts.failSend) throw new Error('The backend is down.');
          sent.push(String(p.text));
          return {};
        },
        ...(opts.watchReply ? { watchReply: opts.watchReply } : {}),
      };
  const tools = buildThreadbearTools(h.runner, me.id, () => Date.parse('2026-10-26T12:00:00Z'), undefined, undefined, undefined, { plainCardNote: false, remote: () => remote, sleep: async () => undefined });
  const send = async (threadId: string) => {
    const r = (await tools.find((x) => x.name === 'send_message')!.handler({ threadId, text: 'How far did it get?' } as never, {})) as { content: { text: string }[]; isError?: boolean };
    return { text: r.content.map((c) => c.text).join('\n'), error: Boolean(r.isError) };
  };
  return { sent, link, send };
}

test('a send whose watch is made carries the reply hint, and a send that fails undoes it', async () => {
  let undone = 0;
  const ok = setup({ watchReply: async () => () => undone++ });
  const r = await ok.send(FAR);
  assert.equal(r.error, false, r.text);
  assert.match(ok.sent[0]!, HINT);
  assert.doesNotMatch(r.text, /Its replies go back/);
  const failing = setup({ watchReply: async () => () => undone++, failSend: true });
  assert.equal((await failing.send(FAR)).error, true);
  assert.equal(undone, 1);
});

test('a thread already watched for another thread here: the sender is told where the replies go, with no hint', async () => {
  const s = setup({ watchReply: async () => ({ elsewhere: OTHER }) });
  const r = await s.send(FAR);
  assert.equal(r.error, false, r.text);
  assert.match(r.text, /^Sent to ba5bb5ec "Rust port" on Cloud\. Its replies go back to thread c0ffee01 here/);
  assert.match(r.text, /read_thread it there for the answer\.$/);
  assert.doesNotMatch(s.sent[0]!, HINT);
});

// 19 Dec review, test gaps: "no watch on a draining runner". A draining
// runner's tools reach other runners' threads through the primary: main.ts
// (remoteControl) hands them primaryRemote, which this uses; that choice,
// inside main(), isn't reachable from a unit test. Its far reports have
// stopped (main.ts, FarReports active), so nothing would pass a reply back:
// the message goes to the primary as that thread's threads.send, an agent's,
// without the line saying a reply comes, and the sender isn't told otherwise.
test("through the primary, as a draining runner sends, the message goes as that thread's send, with no watch and no hint", async () => {
  const s = setup({ primary: true });
  const r = await s.send(FAR);
  assert.equal(r.error, false, r.text);
  assert.equal(r.text, 'Sent to ba5bb5ec "Rust port" on Cloud.');
  assert.deepEqual(s.link.map((c) => [c.method, c.params.threadId, c.params.notOwner]), [['threads.send', FAR, true]]);
  const text = String(s.link[0]!.params.text);
  assert.ok(text.startsWith(AGENT_MESSAGE_PREFIX) && text.endsWith('\n\nHow far did it get?'), text);
  assert.doesNotMatch(text, HINT);
});

test("a watch that can't be made leaves the send going, without the hint", async () => {
  const s = setup({
    watchReply: async () => {
      throw new Error('backend down');
    },
  });
  const r = await s.send(FAR);
  assert.equal(r.error, false, r.text);
  assert.doesNotMatch(s.sent[0]!, HINT);
});

test("a whole id that isn't here gets the main Mac's hint only when that thread messaged this one", async () => {
  const missing = 'deadbeef-0000-4000-8000-000000000000';
  const plain = await setup().send(missing);
  assert.equal(plain.error, true);
  assert.match(plain.text, /No thread with id deadbeef-0000-4000-8000-000000000000 here, and no message in this thread came from it\. list_threads shows/);
  assert.doesNotMatch(plain.text, /passes the reply/);
  const asked = await setup({ first: `${AGENT_MESSAGE_PREFIX}"On the Mac" (deadbeef)]\n\nWhat runs here?` }).send(missing);
  assert.equal(asked.error, true);
  assert.match(asked.text, /It messaged this thread, so the main Mac passes the reply you end this turn with back to it/);
});
