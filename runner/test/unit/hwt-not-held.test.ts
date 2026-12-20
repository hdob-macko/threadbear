// hwt, 19 Dec 2026 review, finding 5: when an agent on another runner
// messages a thread here, this runner notes that nothing from outside holds
// the thread back, so the main Mac can pass its reply back unheld though the
// backend has let go of the thread's first rows (far-reports.ts readHolds,
// tested in far-reports.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHarness } from '../helpers/fakes.ts';
import { HWT_NOT_HELD, hwtSayNotHeld } from '../../src/hwt/not-held.ts';
import { toMessageDoc, type CommandHost } from '../../src/sync.ts';
import { AGENT_MESSAGE_PREFIX } from '../../src/protocol.ts';

const settle = () => new Promise((r) => setImmediate(r));

test("an agent's message from another runner gets the note when nothing holds the thread back, and only then", async () => {
  const h = makeHarness();
  const { thread } = h.runner.create({ text: 'hello', accountId: 'claude-main' });
  const host = hwtSayNotHeld(h.runner, { send: (id, text, images, o) => h.runner.send(id, text, images, o) } as Partial<CommandHost> as CommandHost);
  const notes = () => h.events(thread.id).filter((e) => e.type === 'system.note' && e.text === HWT_NOT_HELD);
  const fromAgent = `${AGENT_MESSAGE_PREFIX}"Ask about runners" (c0ffee01)]\n\nIs harry-main a runner?`;

  host.send(thread.id, fromAgent, [], { notOwner: true, ceiling: 'full' });
  await settle();
  assert.equal(notes().length, 1);
  assert.equal(notes()[0].outside, true);
  // Kept by the backend as a note row, which the main Mac reads.
  assert.deepEqual(
    { role: toMessageDoc(thread.id, notes()[0])?.role, text: toMessageDoc(thread.id, notes()[0])?.text },
    { role: 'note', text: HWT_NOT_HELD },
  );

  // Harry's own message, or the phone's: nothing to say.
  host.send(thread.id, 'From me', [], {});
  host.send(thread.id, 'From my phone', [], { origin: 'phone' });
  await settle();
  assert.equal(notes().length, 1);

  // Held back by an email: no note, so the reply stays held there.
  h.runner.threads.get(thread.id)!.rec.outside = { source: 'email', since: '2026-12-19T10:00:00Z' };
  host.send(thread.id, fromAgent, [], { notOwner: true, ceiling: 'full' });
  await settle();
  assert.equal(notes().length, 1);

  // A send that fails says nothing.
  assert.throws(() => host.send('no-such-thread', fromAgent, [], { notOwner: true, ceiling: 'full' }));
  await settle();
  assert.equal(notes().length, 1);
});
