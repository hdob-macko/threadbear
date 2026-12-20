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
the runner already accepts). Clearing the icon takes that stand-in away
again, so a thread that had no byline gets none back rather than "Started by
Task" (a tool started with `--from Task` and nothing else loses its byline
the same way). Any other `startedBy.icon` is still an SF Symbol
for the byline; apps must not draw `hwt:*` as a symbol.

## Settings (runner.json `hwt.icons`)
The settings in use are
`{ mode: "task" | "folder", folderFallback: "<key>" | "", folders: { "<dir>": "<key>" }, library: { "<key>": { title, picture?, symbol? } } }`.

A tile resolves: task key (mode task) -> the longest matching folder's key ->
folderFallback, only when that folder's key isn't in the library -> normal
tile. A thread in no matching folder keeps the normal tile whatever
folderFallback says.

### Defaults
`defaultTaskIcons()` in `runner/src/hwt/task-icons.ts` is the one copy:
- the main keys (fillout, make, n8n, airtable, zite, splose, stripe, missive,
  gmail, slack, aircall, whatsapp, calendar, github, executor) draw the square
  app icons (`full/fillout.png` and so on), keeping their old symbol where
  they had one;
- each has a `<key>-mark` entry with the cut-out mark (`fillout.png`) or the
  old symbol;
- `event-inbox` and `folder` are symbols;
- both Event Inbox worker folders (`EVENT_INBOX_FOLDERS`, Magpie's included)
  map to `event-inbox`; mode is `task` and folderFallback `""`.

The app's built-in copy, `shared/hwt-icons/defaults.json`, is only for a
runner that hasn't answered. `hwt-task-icons.test.ts` fails when it drifts
from the runner's, or when a default names a picture the app doesn't bundle.

### What runner.json keeps
`hwt.icons.save` takes the whole settings, as the panel shows them, but
runner.json keeps only what differs from the defaults:
- library entries and folders that are new or changed;
- `removed: [keys]`, the default keys left out of the library, only when a
  library was sent, and `removedFolders: [dirs]`, the default folders left
  out, only when folders were sent (a save without them removes nothing);
- mode and folderFallback where they differ.

Reading merges the defaults, less `removed` and `removedFolders`, with the
stored parts on top (library entries and folders key by key). So a default
changed in code later still reaches a runner that has saved, and a removed
default stays removed. A whole copy saved before only the differences were
kept (one with every key) keeps its library as it was, gains the default
folders it didn't have (Harry's, from before the Magpie worker, gains that
folder), and saves back to its differences. A part left out of a save takes
the default. A broken entry, a bad `removed` or `removedFolders` included,
reads as the defaults.

## Pictures
A library entry's `picture` is looked for in this order:
1. an absolute path;
2. a picture the app bundles, by its exact name: `full/<file>` for the square
   app icons in `shared/hwt-icons/full/` (`full/fillout.png`, `full/zite.svg`,
   `full/calendar.png`), `<name>.svg` for the cut-out marks in
   `shared/hwt-icons/`;
3. a file of that name in `~/Library/Application Support/Threadbear/hwt-icons/`
   (one you put there), with no `..` or link leading out of the folder;
4. a bundled cut-out by the name's stem, as the `-mark` entries name them
   (`fillout.png` draws `fillout.svg`).

Only a regular file of 2 MB or less is drawn. With no picture found, the
entry's `symbol` is drawn; with neither, the tile goes on as if the entry
weren't there. The app writes its bundled pictures into `hwt-icons/.bundled/`,
once a run, off the main thread, and only where the bytes there differ; it
never writes into `hwt-icons/` or `hwt-icons/full/`. Each name is looked up
once until the settings next change.

## RPCs
| Method | Params | Result |
|---|---|---|
| `hwt.icons.get` | `{}` | `{ icons, defaults }`: the settings in use, merged with the defaults, and the defaults themselves (for the panel's Reset). A thread's key may read it. The app asks once on connect; `hwt.icons.updated` keeps it current. |
| `hwt.icons.save` | `{ icons }` (the whole settings) | `{ icons }`; keeps the differences in runner.json and sends `hwt.icons.updated { icons }` to every client |
| `hwt.threadIcon.set` | `{ threadId, key }` (`""` clears) | `{ thread }`; saved, mirrored and sent as `thread.updated` like any change. A thread may set its own; other threads need Full. |

## Settings › Folders & icons
The app's panel shows the mode, the folders and the library, and the settings
as JSON to edit. The mode buttons and Save show the change on the rows at
once, and put it back, with the error, if the runner refuses it; while a save
is on its way they take no clicks. The box fills again when the runner's
settings change (its first answer, `hwt.icons.updated`), unless it holds
edits not saved yet. Reset to defaults puts the runner's defaults in the box
(the built-in copy if the runner didn't send them); Save keeps them.

## CLI
- `tb new "..." --task-icon <key> [--from "Event Inbox"]`
- `tb icon <threadId|self> <key|none>` (`self` = `THREADBEAR_THREAD_ID`, which every Threadbear CLI has)
- `tb icons list [--json]`

## Tests
- `runner/test/unit/hwt-task-icons.test.ts`: the defaults, merging, what
  runner.json keeps, the RPC methods, and what a thread's own key may do with
  them (rpc-gate's two hwt lines).
- `runner/test/unit/hwt-task-icons-cli.test.ts`: `tb icon`, `tb icons` and
  `tb new --task-icon` through a real server, gate and tb.
- `features/hwt-folders-icons.feature`: the icon on a row and this panel,
  against the mock runner (`mock-runner/hwt-icons.mjs`, the runner's own icon
  code), read from the app's automation dump: a sidebar row's `taskIcon` (the
  key its tile draws, `hwt_task_icons::drawn_key`) and
  `settingsWindow.foldersIcons` (what the panel last drew). They pass on a
  Mac; Windows and Linux are marked pending, not tried there.

## Rules for Event Inbox workers
Set an icon at start (the router guesses one from the item's source and
title), then change it once you know where the failure is: the failing system
wins over how it was reported (a booking problem caused by a Make scenario is
`make`; a broken Fillout form is `fillout`).
