# hwt: tabs (Harry's fork, 1 Dec 2026)

Not upstream. The code is `desktop/gpui/src/hwt_tabs_filter.rs`; every hook into Mike's files is a one-liner marked `// hwt:` (main.rs, shell.rs, sidebar.rs, thread_panels.rs), so his releases still come in cleanly.

The project filter pills over the thread list, and their `[` and `]` keys, came out on 10 Dec 2026: Mike's Inbox grouping by project, folder or machine (release 2026-12-09) does that job, and Harry prefers it.

## What it does

- **Open in New Tab** on a thread's right-click menu (and its ... menu): the thread opens as a tab beside the main panel, in the same tab group, instead of a split you'd then drag across. Picking the thread again anywhere brings its tab to the front, as Open in New Panel does.
- **⌘T** (Ctrl+T off a Mac): the thread in the main panel moves to a tab of its own, and the main panel comes to the front on a new thread with the box ready to type in, as a browser's new tab does.

## Taking it out

Delete `hwt_tabs_filter.rs` and the `// hwt:` lines that name it, and turn `open_thread_in_panel_as` back into the body of `open_thread_in_panel` in thread_panels.rs.
