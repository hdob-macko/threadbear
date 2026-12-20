# hwt: updates in quiet hours, and threads that wait through a restart (Harry's fork, 20 Dec 2026)

Not upstream. Two changes for one complaint: on the MacBook Pro, a runner
following `main` switched to a new release three times in a working day, each
time on a Mac already under heavy load (npm ci and the smoke test for the new
release, Spotlight indexing its folder). The new runner's event loop stalled
for 17 seconds after one switch, and the app showed "The runner is restarting.
Reconnecting..." with "Couldn't load this thread. Not connected to the runner.
Try again" in place of the open thread.

## The update window (runner)

`runner.json`:

```json
"hwt": { "updateWindow": { "from": "22:00", "to": "07:00", "timeZone": "Europe/London" } }
```

or the same in one string, `"hwt": { "updateWindow": "22:00-07:00 Europe/London" }`.
The time zone is optional (the Mac's own when left out), and a window may
cross midnight. It's read at every check, so setting it needs no restart.

Outside the window the updater still looks at `main` every five minutes (and
follows GitHub's, on a `followOrigin` machine), but when `main` has something
to build it holds: no backend deploy, no build, no switch. The first check
after the window opens builds as usual, and the restart still waits for busy
threads. A build that started inside the window finishes and switches even if
that's a little past its end.

While it holds:

- `tb status` says `Following main: main at abc1234 is newer, waiting for the
  update window (22:00-07:00 Europe/London), which opens in 7h 58m`.
- The Updates panel says "The runner from main at abc1234 is waiting for the
  update window (...)". (`runner.updates` carries `waitingForWindow` and
  `windowOpensAt`, docs/protocol/updates.md.)

`tb updates now` builds and switches straight away, for an urgent fix: it
lasts for one build, or an hour if there's nothing to build. A setting that
can't be read (a bad time, an unknown time zone) holds nothing, and `tb status`
says what's wrong with it.

Only the runner's own self-update is held. The desktop app's update, `tb land`
and Mike's releases are unchanged. Code: `runner/src/hwt/update-window.ts`,
`RunnerUpdater.holdForWindow` in `runner/src/update.ts`; tests:
`runner/test/unit/hwt-update-window.test.ts`.

## A thread that waits through a restart (desktop app)

A read of a thread that fails on the connection (not connected, the
connection closed, or no answer in time: a runner restarting, handing over,
or too busy to answer) no longer says "Couldn't load this thread" straight
away. For up to three minutes (`UNREACHABLE_GRACE` in
`desktop/core/src/thread_load.rs`):

- A thread already showing keeps its messages and scroll position, with
  nothing on the error line, under the connection bar, and reloads in place
  when the runner answers.
- A thread opened meanwhile (or by a new version of the app swapping in) shows
  its spinner.
- The pane on show reads again every five seconds, as a runner that was only
  too busy brings no reconnect; it also reads again when the connection comes
  back, as before.

Past three minutes it's a failure as before: "Couldn't load this thread." with
Try again, or the error line over the messages already shown. Any other
failure (the runner answering with an error) is said at once, as before. Spec:
`features/connection.feature`, "A thread opened while the runner restarts
waits for it rather than failing".
