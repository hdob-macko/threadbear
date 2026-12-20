# Task icons (heyWebTeam fork)

Our own addition, not Mike's. Event Inbox worker threads show the kind of task
(Fillout, Make, n8n...) in the row's tile instead of the runner's glyph.
Threads without one keep the normal tile. Code: `runner/src/hwt/` (runner),
`desktop/gpui/src/hwt_task_icons.rs` and `settings_window/folders_icons.rs`
(app). Upstream files only carry small hooks marked `// hwt:`.

## On a thread
The key rides on the existing `startedBy.icon` as `"hwt:<key>"`, so Convex,
the mirror and other runners need no change. A thread with no `startedBy`
gets `{ kind: "tool", label: "Task", icon: "hwt:<key>" }` (`kind` stays one
the runner already accepts). Any other `startedBy.icon` is still an SF Symbol
for the byline; apps must not draw `hwt:*` as a symbol.

## Settings (runner.json `hwt.icons`)
`{ mode: "task" | "folder", folderFallback: "<key>" | "", folders: { "<dir>": "<key>" }, library: { "<key>": { title, picture?, symbol? } } }`.
Missing keys take the defaults in `runner/src/hwt/task-icons.ts`
(`/home/harry/event-inbox-worker` -> `event-inbox`, brand pictures in
`shared/hwt-icons/`). A tile resolves: task key (mode task) -> the longest
matching folder's key -> folderFallback, only when that folder's key isn't in
the library -> normal tile. A thread in no matching folder keeps the normal
tile whatever folderFallback says.

## RPCs
| Method | Params | Result |
|---|---|---|
| `hwt.icons.get` | `{}` | `{ icons }` (merged with defaults). A thread's key may read it. |
| `hwt.icons.save` | `{ icons }` (the whole settings) | `{ icons }`; writes runner.json and sends `hwt.icons.updated { icons }` to every client |
| `hwt.threadIcon.set` | `{ threadId, key }` (`""` clears) | `{ thread }`; saved, mirrored and sent as `thread.updated` like any change. A thread may set its own; other threads need Full. |

## CLI
- `tb new "..." --task-icon <key> [--from "Event Inbox"]`
- `tb icon <threadId|self> <key|none>` (`self` = `THREADBEAR_THREAD_ID`, which every Threadbear CLI has)
- `tb icons list [--json]`

## Rules for Event Inbox workers
Set an icon at start (the router guesses one from the item's source and
title), then change it once you know where the failure is: the failing system
wins over how it was reported (a booking problem caused by a Make scenario is
`make`; a broken Fillout form is `fillout`).
