# Grouping Event Inbox worker reports of one outage (hwt)

Our fork's addition, not Mike's (`runner/src/hwt/worker-blockers.ts`, with
hooks in `runner/src/runner.ts`). When the Executor worker connector is down,
every Event Inbox worker the router starts reports the same blocker, and each
report would be its own card. The runner keeps the first one visible and puts
the rest away under it, so Harry sees one card for one outage. Each task stays
separate in Event Inbox; only the thread cards are grouped.

## What counts as the same outage

A report is only a candidate when all of these hold:

- Its thread runs in an Event Inbox worker folder
  (`/home/harry/event-inbox-worker` or `/home/harry/event-inbox-worker-magpie`)
  and is the router's automatic first attempt: one message, `fireId:
  auto:unclaimed`, an incident id, and nothing from Harry.
- Its only tool calls are ToolSearch, short sleeps and end_turn. A real tool
  call, or a later search that found the worker's tools, rules it out.
- ToolSearch named the Executor worker among the servers whose tool list
  failed (`list`) or that failed to connect (`connect`), and the headline says
  the connector won't load or list its tools.
- Its card asks nothing beyond that. An approval, payment, delete, patient,
  password, consent, "fixed" or "retrying" anywhere in it keeps it separate.

A report then joins a leader on the same runner, login, folder and cause,
within 15 minutes of the leader's report, while the leader is idle in the
inbox and its report's turn is still its last (no reply from Harry, no rename,
no later turn).

## The vote

For a second report, the runner asks Magpie on this machine
(`http://127.0.0.1:3425/v1`) whether the two describe one shared blocker:
first `group/decisions` (Jev, on OpenRouter, 4 seconds), then
`group/decide` (the local model, 6 seconds). Only the matched failure phrases
go, never prompts, task or account names, ids or message text.

- GROUP groups it. SEPARATE keeps it visible.
- With no answer (both down or unsure), a `list` failure still groups, as the
  named failure list is evidence enough; a `connect` failure stays visible.
- The vote never holds up the turn. If it's still out when the turn ends, the
  report stays visible and is grouped once the vote comes in, if nothing has
  changed since.

## What Harry sees

- The grouped report gets the note "Same Executor blocker reported in thread
  `<leader>`. The Event Inbox task is unchanged." and is archived. Its card is
  dropped.
- Once it's archived, the leader gets a note: "Same Executor failure, N tasks
  affected (who grouped it). `<incident>` is in archived thread `<id>`. ...".
  "Who grouped it" says "Jev on OpenRouter voted to group them", "the local
  model voted to group them", or "matching tool-list failures".
- The leader's title becomes "Executor worker tools unavailable · N tasks
  blocked" (or "connection failed"), with the Executor icon.
- Both notes go up to the backend with the thread (marked `elsewhere`, as a
  note about an ask settled in another thread is), so the Mac and the phone
  show them for harry-core's workers too, as they do the title and icon.

A report that isn't archived after all (a card still open, a message queued
for it) isn't counted by the leader.

## Turning it off

In `runner.json` on the runner the workers use (harry-core):

```json
{ "hwt": { "workerGrouping": false } }
```

It's read each time a report ends, so no restart is needed. Every report then
stays visible, and Magpie is never asked.

## Tests

`runner/test/unit/hwt-worker-blockers.test.ts`, and the worker scenario in
`runner/test/helpers/hwt-scenarios.ts` (run by `scenarios.test.ts`), which
reads the leader and a grouped report on harry-core, on another Mac and on
the phone.
