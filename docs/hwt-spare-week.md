# hwt: spare-week alert fixes, and its jobs running through Magpie (Harry's fork, 19 and 20 Dec 2026)

Not upstream. Fixes to Mike's "Tell me when a week's about to go unused"
alert (`runner/src/spare-week.ts`), after the alerts for claude-3 and claude-4
on 19 Dec 2026 went wrong in five ways, and (20 Dec) the alert's thread and
the jobs it starts running through Magpie instead of on the raw login.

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
claude-4 stays until it resets (26 Dec 01:00Z). Claude readings don't replace a
login's whole window list (`full` is false for Claude), so it doesn't clear
sooner. Since claude-4 got a Magpie pool (20 Dec, below) it can't cause a nudge:
a model's own week alone doesn't nudge a login that goes through a pool.

## Does the alert read Magpie? No. Do its jobs run through Magpie? Yes (20 Dec)

**The numbers stay Threadbear's own.** (From a read of Magpie's source as
cloned on 1 Dec 2026, then checked against the live hub on 20 Dec: the
hub's numbers for claude-1, claude-2 and claude-3 agree with Threadbear's.)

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

**The work runs through Magpie.** claude-1 to claude-4 are plain Claude Code
logins: they have none of Harry's global instructions, session memory, skills
or Executor. The `magpie` login does (the hub adds them). So with
`hwt.spareWeekVia` set in `runner.json` (below), the alert's thread, and
every job the agent starts after Harry says yes, run on the `magpie` login,
not on the login whose week it is. The thread is still titled and filed for
that login ("Ideas for claude-3's spare week").

The wrinkle is that the jobs must spend one login's week and no other, and
Magpie can't pin an account by model name:

- `claude/claude-opus-5-5#<account id>` is a 404 from the gateway (tested 20
  Dec: the hub then tried every Claude account in turn). The `#id` form only
  works as a member of a pool.
- A pool picks its own member, so `group/harry` could spend any of them.
- Threadbear's model menu only lists pools.

So each Claude subscription a Threadbear login uses has a **one-account
pool** on the hub: one member (`claude/claude-opus-5-5#<account id>`), routing
`order`, no fallback. It spends that account and nothing else, and it shows in
the `magpie` login's model list like any pool.

| Threadbear login | Account on the hub | Pool (model id) |
| --- | --- | --- |
| claude-main, claude-1 | harry@, the personal plan (not harry@'s Team seat) | `group/claude-harry-only`, "Claude harry@ only" |
| claude-2 | team@, the Team seat | `group/claude-team-only`, "Claude team@ only" |
| claude-3 | info@, the Team seat | `group/claude-info-only`, "Claude info@ only" |
| claude-4 | info@, the personal Pro plan (not info@'s Team seat) | `group/claude-info-personal-only`, "Claude info@ personal only" |

Each pool's member was confirmed against `magpie accounts claude --json` and
`magpie group <id>` on the hub (harry-core) on 20 Dec, and each pool answered
one tiny turn, with the hub's own usage log showing which account served it.
The groups were made with `magpie group add`; before that the hub's config was
copied to `/home/magpie/config-backups/before-one-account-pools-20261220-211911/`
on harry-core (and to `before-claude4-pool-20261220-232228/` before claude-4's).
Undo: `magpie group rm claude-harry-only` (and `-team-only`, `-info-only`,
`-info-personal-only`). The pools are `listed no`, like the 25 older ones:
`listed` would also list a pool's member models on their own, which isn't
wanted here.

What puts a pool in Threadbear's model menu is the `magpie` login's own list,
`modelPicker.options` in its `settings.json` (`~/.claude-magpie/settings.json`
on the Mac). It's kept by hand, not read live from the hub, so a new pool needs
a row there (`group/claude-harry-only[1m]`, label "Claude harry@ only", and so
on; all four are in, with backups beside the file named
`settings.json.bak-20261220-one-account-pools` and `-claude4-pool`). The runner reads the list
again when it starts and when the model picker opens, and
`tb rpc accounts.refreshModels '{}'` does the same. The `magpie` logins on
harry-core and harry-main use a gateway key that names its groups, so they
can't use these pools; the alert only runs on the main Mac's runner.

`runner.json`, in Harry's own file (read each time, so no restart):

```json
"hwt": { "spareWeekVia": { "login": "magpie", "pools": {
  "claude-main": "group/claude-harry-only", "claude-1": "group/claude-harry-only",
  "claude-2": "group/claude-team-only", "claude-3": "group/claude-info-only",
  "claude-4": "group/claude-info-personal-only" } } }
```

What the alert does with it (`hwt/spare-week-via.ts`):

- **Not set:** Mike's alert, on the login itself.
- **Set, and the login has a pool that's in the `magpie` login's model list:**
  the thread starts on `magpie` pinned to that pool's model, and its first
  message says where it runs, in plain words for Harry and as instructions for
  the agent ("create_thread: account "magpie" and model "<pool>", never the
  login itself"). The last call and a retry after a stalled first try say the
  same. A pool is a million-token window or not, so the list's `<pool>[1m]` is
  taken before `<pool>`. A thread that was already open and began on the raw
  login (before this was set up, or moved since) can't move, so its last call
  and retry say it isn't on Magpie and still send its jobs to the pool
  (`here` in `brief`; the thread's real login and model come from `where`).
  Find work for it only takes the person back to an open thread.
- **Set, and the login has no pool** (none today; claude-4 until 20 Dec):
  nothing starts. A notice in
  the app says why ("claude-4's week is about to go partly unused ... Nothing
  was started: claude-4 isn't on Magpie ..."), and Find work for it says the
  same. It never falls back to the raw login. The notice goes at each of the
  alert's two stages (a day out, then the last call), not once for the week, so
  a pool added after the first still gets its last call. A notice reaches only
  an open app, so it waits, unsaid, until the app is connected (`appConnected`).
- **Set, and the pool isn't in the model list yet** (the list is read when
  the runner starts and when the model picker opens): the alert asks the
  runner to read it again, says nothing, and tries again at its next check
  (every half hour). It starts nothing on a guess, because Threadbear would
  quietly swap a model that isn't in a login's list for that login's default
  (`group/harry[1m]`), which spends a different allowance.
- **Set but wrong** (no `login`, no `pools`, a pool that isn't a string): the
  same as no pool for every Claude login, with the reason in the notice.
- **A Codex login, or the `magpie` login itself:** not sent through a pool.
  The hub has no pool for a Codex account, and `magpie` already runs there, so
  they start as Mike's alert would.

Things to know:

- A one-account pool has no fallback, so if that account's 5-hour window is
  full, a job on it fails rather than spending another account's allowance.
  That is what an alert about one login's week wants.
- The pool's member is Opus. A model-week window (the Team-only "Weekly Fable")
  can't be spent through it, so a login that goes through a pool isn't nudged
  for one alone (`spendableThroughPool`; the main week still is), and the agent
  is told to leave out jobs meant for one.
- Threadbear quietly gives a model a login doesn't list the login's default
  (`checkSettings` in `new-threads.ts`, Mike's, left alone), which for a pool
  that dropped out of the list would spend another account's allowance. The
  alert checks the pool is listed before it starts the thread, and the brief's
  last step (`checkLine`) makes the agent check `list_accounts` before the
  first job, read the model `create_thread`'s reply says the job really got,
  and interrupt one that isn't the pool. That is the agent's check, not the
  runner's: nothing in the runner refuses the swap.
- claude-main and claude-1 are the same account and share a pool. claude-main
  goes through the hub itself, so its own readings are whichever account
  answered; an alert on it means little (below).
- claude-4's plan (info@'s personal Pro) was signed in to the hub on 20 Dec at
  Harry's ask, as its own account beside info@'s Team seat: the hub lists it
  as `info@thegenderhormoneclinic.com · pro` (member `#a8e3fd47ea068d3b`), the
  Team seat as `... · The GHC · team` (`#0a246017d744bba0`). Magpie warns that
  Anthropic may act on an account it sees used outside its own apps; Harry
  took that risk. It is in none of the hub's account groups, so a key limited
  to one of them never uses it; a key with no account limit (the Mac's
  `macbook` key, which the `magpie` login uses) can. Like every hub account, it
  can also take over for plain `claude/...` callers when the active account
  runs out. Opus with `[1m]` works on it: the test turn was served by it.

To add a login: on the hub, `magpie accounts add claude` (it prints a sign-in
link and waits; Aside's agent signs in and picks the plan, and the browser's
last address, `http://localhost:<port>/callback?...`, goes back to it, pasted
at its prompt or straight through an `ssh -N -L <port>:127.0.0.1:<port>
harry-core` tunnel from the Mac the browser is on). Then `magpie group add
"Claude x@ only" models=claude/claude-opus-5-5#<account> routing=order
stays=session`, where `<account>` is the name `magpie accounts claude` shows
(stored as the account id; check `magpie group <id>` names the right plan).
Try one tiny turn and read the hub's usage log for the account that served it
(its `req` is the pool), add the picker row, then add `"<login>": "<pool id>"`
under `pools` in `runner.json`.

Files: `runner/src/hwt/spare-week-via.ts` (the route, `viaApplies`,
`spendableThroughPool`, `onRoute`, the words), `runner/src/spare-week.ts`
(`via` in `summary`, `brief`, `check`, `retryStalled`, `findWork`; `wayFor`,
`unusedWords`; the `where` and `appConnected` deps), the `// hwt:` lines in
`runner/src/main.ts`. Tests: `runner/test/unit/hwt-spare-week-via.test.ts`
and the "through Magpie" tests in `runner/test/unit/spare-week.test.ts`.
To take it out: remove `hwt.spareWeekVia` from `runner.json` (the alert
goes back to the login itself), or drop `spare-week-via.ts` and its test, the
`via` line in `main.ts` and the via parts of `spare-week.ts`.

The Executor architecture guide (`skill-library/architecture`) and the
systems index say the same: spare-week jobs run through the one-account
pools, not on `claude-N`.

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
