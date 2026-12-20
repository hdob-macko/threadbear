# Limits on the runner's `ps` calls, and why `ps` sticks (hwt)

Our fork's fix, 20 Dec 2026, for two things with one cause: `ps` calls of the
live runner's that were stuck for 3 to 6 minutes (19 Dec, load about 240), and
tests that stood still for nearly four minutes at the start of a full run on a
Mac (20 Dec, load about 110).

## Why `ps` sticks

- On macOS a list of every process (`ps -ax`, `ps -A`, `lsof`) waits for any
  program that's halfway through starting (an `exec`). A look at one process
  (`ps -p`) waits only for that one.
- An `exec` first ends the other threads of its own process. A thread at
  background priority gets no turn while the Mac is busy, so that `exec`, and
  with it every list of processes on the Mac, can hang for minutes.
- A `ps` that's waiting can't be stopped: killed, it goes once the `exec` is
  done. So node's `timeout` doesn't hold. `execFile` calls back only when the
  process has gone, and `execFileSync` stops the whole runner till then.

Any program can do this to the runner, so it needs the limits whatever we fix.

## What did it in our test runs

Perl's `Cwd`, which `File::Path`, `File::Spec`, `File::Temp` and `FindBin`
load, asks whether `/bin/pwd` may be run. For that perl looks up the user's
groups, which macOS does on a background thread that stays for over 2 s.
`perf-children.pl --child` loaded it and then started its command in the same
process, so on a busy Mac that command, and every list of processes, waited for
the thread.

Neither `--child` nor a run inside another (`perf-lock.pl`) loads them before
its `exec` now. **Perl that ends in an `exec` in its own process mustn't load
`Cwd`, or look up the user's groups any other way (`-r`, `-w`, `-x`, `$)`),
first.** After a `fork` it's fine: the new process starts with one thread.

Measured on the MacBook, running the 40 longest test files 21 at a time: before,
one list of processes took up to 69 s, and for 164 s of 300 none was answered
(73 s of 280 in a second run). After, the longest took 0.8 s.

## The limits

In `runner/src/hwt/ps-limit.ts`:

| Look | Limit | Past it |
|---|---|---|
| Every process (`psText`) | 10 s; 30 s for the frozen-CLI and tool-start looks, 60 s for stuck jobs, 6 s for a connection's | Fails. `ps` is killed, and let go of a second later if it hasn't gone. With three of those still there, no new one is started. |
| One process (`psOf`, through `/bin/sh` so that the limit holds) | 3 s for all the `ps` it takes | Every such look is off for 5 s, and that process's for 5, 10, 20, 40, then 60 s, as the runner does nothing else while it waits for one. |

A look at one process (`processLook`) has three answers: the process, `null`
(`ps` answered: there's none) and `'unsure'`. `processInfo` still says `null`
for both of the last two, so it's only for callers that do nothing on `null`.

## What each caller does when `ps` doesn't say

| Where | What it does |
|---|---|
| The 5 s scan for tool commands' process groups (`proc.ts`, `scan`) | Keeps every group it knew of and scans again in 5 s. Warns in the log after three failures in a row. |
| A CLI or group whose start time couldn't be read | Marked `unread`, and read by the next scan. |
| Stopping a thread's tool commands (`toolGroups`), and what an earlier runner left (`sweepOrphans`) | Doesn't signal a group it's unsure of, nor forget it: it's held in `children.json`, asked about every 5 s, and stopped once `ps` says it's still that group. |
| Whose process group a connection is in (`threadOfGroup`) | Closes the connection with 4503, so the client tries again. Never takes it for the owner's. |
| Which process a connection is from (`peer.ts`) | The same. |
| Whether another runner has the data folder (`lock.ts`) | Takes it as held, so a second runner doesn't start. |
| Whether a draining runner is still there (`handover.ts`) | Takes it as there, so its CLIs aren't stopped or its threads taken. Signals it only when certain. |
| Whether a runner is starting (`tb-connect.ts`) | Tries again. |
| Which app started the runner (`update.ts`) | Says nothing about the launcher app until the next check. |
| Frozen CLIs, stuck jobs, whether a command began a process | Skips that look, or answers "maybe", as before. |

A machine with no `ps` at all still counts as "no such process", as it did.

Outside the live runner, `tb-dev.ts`, `scripts/deploy.mjs`,
`install-runner.sh` and `scripts/limit-step.mjs` still wait for as long as `ps`
takes.

## Tests, and taking it out

- `runner/test/unit/hwt-ps-limit.test.ts`: each caller with a `ps` that hangs
  and can't be told to stop.
- `runner/test/unit/hwt-perf-exec.test.ts`: the perl scripts start a command
  without `Cwd`, and with one thread on a Mac.

Lines of ours in Mike's files are marked `hwt:`. `sameGroup` is now
`groupLook`, so a release that brings a new caller of it fails the type check
rather than taking `'unsure'` for yes.
