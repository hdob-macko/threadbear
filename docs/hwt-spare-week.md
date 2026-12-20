# hwt: spare-week alert fixes, and why it doesn't read Magpie (Harry's fork, 19 Dec 2026)

Not upstream. Fixes to Mike's "Tell me when a week's about to go unused"
alert (`runner/src/spare-week.ts`), after the alerts for claude-3 and claude-4
on 19 Dec 2026 went wrong in five ways.

## What went wrong, and what changed

1. **Wrong reset time.** claude-3 and claude-4 are two different Anthropic
   plans (a Team seat and a personal Pro plan) signed in with one email. The
   usage check copies each login's reading onto any year-token login with the
   same email (`limit-recheck.ts`, for token-only folders), so the two kept
   overwriting each other: claude-4 showed claude-3's weekly reset and claude-3
   was alerted with claude-4's. The alert's "23:00Z tonight" was claude-4's real
   reset; `list_accounts` was showing the Team seat's. Now a reading is only
   copied when the plan and the weekly reset agree (`hwt/usage-twins.ts`, one
   line in `limit-recheck.ts`).
2. **Wrong login.** A thread is created pinned to the login the alert is
   about (a test now says so). Something later moved it to claude-main and a
   `group/*` model, which goes through Magpie and spends its pool, not the
   week the alert was about. Nothing in the runner's records says who moved
   it. The thread's title and first message now name the login, so a move is
   visible, and (3) means it needn't be touched to get going.
3. **It stalled.** The first turn did start, then failed 15 minutes later with
   "Looking at ~/Projects took over 120 s" (the folder look before a turn).
   Nothing asks again after a failed turn the runner started, so it sat in
   error until Harry wrote. Now each check sends the brief again to a
   suggestion thread whose first try failed before a session began (not one
   waiting for room or the network, which carry on by themselves, and not one
   that got going and failed later), while its login is usable and still has
   20% or more to spare, twice at most, in the same thread, with a note
   saying why (`retryStalled`; the count is in `runner/spare-week.json`).
4. **Same title twice.** Titles are `Ideas for <login name>'s spare week`
   (claude-3, claude-4). No email in a title or in the message.
5. **First message was the agent's checklist.** It now opens with a short
   plain paragraph (which login, how much would go unused, when it resets in
   Harry's time, what the agent will do), then `For the agent:` and the
   full brief as before.

Files: `runner/src/spare-week.ts` (`summary`, `retryStalled`, `threadStalled`,
`title`), `runner/src/hwt/usage-twins.ts`, `// hwt:` lines in
`runner/src/limit-recheck.ts` and `runner/src/main.ts`, the title in
`features/usage.feature`. Tests: `runner/test/unit/spare-week.test.ts`,
`runner/test/unit/hwt-usage-twins.test.ts`.

Merging Mike's releases: `spare-week.ts` is his file with our edits in
`brief()`, `check()`, `title()` and the deps type; keep both on a clash. To
take it all out, drop `usage-twins.ts` and its test, the two `// hwt:` lines
in `limit-recheck.ts`, the `stalled` dep in `main.ts`, and revert `spare-week.ts`.

Not fixed: a Team-only "Weekly Fable" window that the old copying left on
claude-4 stays until it resets (26 Dec 01:00Z) and could cause one stray nudge
on 25 Dec; Skip it. Claude readings don't replace a login's whole window list
(`full` is false for Claude), so it doesn't clear sooner.

## Should the alert read Magpie instead?

No, and the jobs shouldn't go through a Magpie pool either. (From a read of
Magpie's source as cloned on 1 Dec 2026; the live hub wasn't contacted.)

- **Same source.** Magpie's Claude windows come from the same two places
  Threadbear's do: the CLI's rate-limit events and `claude -p /usage`. It can't
  be more right about a login than Threadbear is, and the 19 Dec mismatch was
  Threadbear copying one login's reading onto another, not a difference from
  Anthropic.
- **Fresher here.** Threadbear reads every login about every 10 minutes with
  the exact reset. Magpie refreshes the active account on a timer and the
  others when it serves a turn, so a login used outside it (claude-1 to
  claude-4 talk to Anthropic directly) goes stale.
- **No pool number.** Magpie tracks allowance per upstream account. A pool
  (`group/x`) is a routing list, so "how much is left in the pool" isn't
  something it has.
- **Access.** The hub is remote (a Tailscale host) and its quota endpoint
  needs a gateway key. Threadbear has none and mustn't borrow the one in
  Claude's settings. Its one Magpie call today (`hwt/worker-blockers.ts`) is
  keyless and on the hub's own machine.
- **Routing.** The jobs have to spend one login's week. A pool picks its
  member itself unless pinned with `#account`, which needs the hub's
  account names matched to Threadbear's logins. Pinned to the login, as now, is
  exact.

Worth doing later, not built:

1. A cross-check. With a read-only gateway key saved under the data folder's
   `secrets/`, read `GET /v1/magpie/quotas` every few hours and log when a
   login's weekly reset differs from Threadbear's by over a minute. It would
   have caught 19 Dec at once. Needs Harry to make the key.
2. claude-main goes through the hub, so its readings are whichever account
   answered (on 19 Dec its weekly read 0% with a reset time already past). The
   alert on it means little: skip it, or read it from Magpie.
3. Key readings shared between runners by email and org, as Magpie does,
   instead of `provider:email` (`usage.ts`); only matters with a second runner.
