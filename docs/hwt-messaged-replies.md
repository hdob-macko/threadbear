# Replies from a thread a Mac agent messaged on another runner (hwt)

Our fork's addition to Mike's far reports (`runner/src/far-reports.ts`,
docs/protocol/runners.md "Reporting back"). Mike's version passes back replies
from threads the main Mac *started* on another runner. Ours also passes back
the reply when an agent on the Mac *messages* a thread on another runner
(`send_message` through the relay), because a runner on a runner key, such as
the cloud box, can't message the Mac's threads back.

## How it works

- `send_message` to another runner's thread calls `watchReply`
  (`threadbear-mcp.ts`), which records a messaged watch (`addMessaged`): the
  thread, the Mac thread that sent the message (the starter), and the thread's
  newest row in the backend as the message went (`afterSeq`).
- The message's text starts with the line `send_message` always puts first,
  `[Sent by the agent in the thread "<title>" (<id8>)]`. The watch owes the
  one turn that holds the row with that line and the starter's short id, after
  `afterSeq`. It doesn't owe the first turn with a row after the line: the
  backend lags the other runner, so a turn that had ended before the message
  can still be arriving (19 Dec 2026 review, finding 3).
- Once that turn has ended, its reply goes to the starter as an agent's
  message ("where this thread messaged it"). If the turn is no longer on the
  newest page of rows, it's read on from the line. If the message never
  reaches a turn there, the watch is dropped after a week.
- Each message the starter sends owes a reply (19 Dec 2026 review, finding
  8). A second message while the first is still owed adds one to the watch
  rather than finding it and getting nothing. One turn answers every message
  that went into it, so two messages steered into the same running turn get
  one reply; messages that start turns of their own get one each. The watch
  ends once none is owed. A send that fails takes its message back off.
  The counts only go up (sent, answered, failed), so a message sent while the
  Mac is reading that thread isn't lost when the read is written back.
- A thread here other than the watch's starter that messages the thread is
  told in the send result that the replies go back to the starter (a watch is
  never taken over), so it reads the thread there for its answer. A thread the
  Mac started there already gets every turn's reply, so its own messages need
  nothing more.
- A watch that can't be made (the backend can't be read) is logged, and the
  message goes without the line saying its reply comes back.

## A thread id that isn't on this runner

On the other runner, `send_message` to a whole thread id it can't find says
the main Mac passes the reply back only when a message in this thread came
from that thread (its first line names the id). Otherwise it just says the
thread isn't here, as a typo or a deleted thread would be.

## Holds from outside content

As in Mike's version, the reply holds the starter back if an email or other
outside content held that thread back (`readHolds`, `heldFor`). The holds are
read from the thread's first row, and the reply waits until they're all read,
so a long thread's reply isn't held just because reading took more than one
look.

The backend lets go of a runner's oldest rows. Once a thread's first rows are
gone, the Mac can't tell whether an email marked it long ago, so it treats the
thread as held until something lifts the hold. Usually that's a message from
Harry in the thread, but a thread that only agents write to never gets one.
So when an agent on another runner messages a thread, the runner that has the
thread adds a note to it if nothing holds it back
(`runner/src/hwt/not-held.ts`, wired into the phone and relay commands in
`main.ts`). The note says:

> An agent on another runner messaged this thread, and nothing from outside
> (an email) holds this thread back, so its reply goes back to that agent as
> it is.

The Mac counts that note as a lift. Only a runner writes notes, and a thread
that outside content holds back gets no note, so its reply still comes back
held. A runner without this change adds no note, and the reply is held as
before. The wording is compared exactly, so changing it means updating both
sides.

## Tests

`runner/test/unit/far-reports.test.ts` (the tests marked hwt),
`runner/test/unit/hwt-not-held.test.ts` and
`runner/test/unit/hwt-messaged-sends.test.ts`.
