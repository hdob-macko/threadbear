// hwt (19 Dec 2026 review, finding 5): when an agent on another runner
// messages a thread here (its send_message through the relay: a `send`
// command by an agent), this runner says in the thread, as a note, that
// nothing from outside holds it back, when nothing does.
//
// The main Mac passes that thread's reply back to the agent (far-reports.ts,
// messaged watches) and reads the thread's holds from its notes in the
// backend. When the backend has let go of the thread's oldest rows it can't
// tell whether an email marked it long ago, so it counts the thread as held
// until a lift: a message of Harry's there, which a thread only agents write
// to never gets. Every reply came back held. This note is a lift it can trust:
// only a runner writes notes, and a thread outside content holds back gets
// none, so its reply still goes back held. A runner without this says
// nothing, and the reply is held as before.
import type { Runner } from '../runner.ts';
import type { CommandHost } from '../sync.ts';

// Compared word for word on the main Mac (far-reports.ts readHolds).
export const HWT_NOT_HELD = 'An agent on another runner messaged this thread, and nothing from outside (an email) holds this thread back, so its reply goes back to that agent as it is.';

// The commands an app or the main Mac sends here, with that note after an
// agent's message.
export function hwtSayNotHeld(runner: Runner, host: CommandHost): CommandHost {
  return {
    ...host,
    send: (threadId, text, images, opts) => {
      const sent = host.send(threadId, text, images, opts);
      // Once it's in, so the hold it reads is the one the message met.
      if (opts.notOwner) void Promise.resolve(sent).then(() => sayNotHeld(runner, threadId), () => undefined);
      return sent;
    },
  };
}

function sayNotHeld(runner: Runner, threadId: string): void {
  const st = runner.threads.get(threadId);
  if (!st || st.rt.deleted || st.rec.outside) return;
  try {
    // outside: the backend keeps the note (sync.ts toMessageDoc).
    runner.emit(st, { type: 'system.note', text: HWT_NOT_HELD, outside: true });
  } catch (e) {
    runner.log.warn("couldn't say a thread isn't held back", { threadId, error: String((e as Error)?.message ?? e) });
  }
}
