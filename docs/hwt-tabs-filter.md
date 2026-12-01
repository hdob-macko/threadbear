# hwt: project filter and tabs (Harry's fork, 1 Dec 2026)

Not upstream. The code is `desktop/gpui/src/hwt_tabs_filter.rs`; every hook into Mike's files is a one-liner marked `// hwt:` (main.rs, shell.rs, sidebar.rs, thread_panels.rs), so his releases still come in cleanly.

## What it does

- **Project filter.** A row of pills sits under the search box, over the thread list: All, then each project that isn't archived, then each other runner that has threads (the Cloud server, the Mac mini), with the number of open threads in each. Picking a project shows only its threads; picking a runner shows only the threads on it, which matters for harry-core's Event Inbox workers as they belong to none of this Mac's projects. It lasts while the app runs.
- **`[` and `]`** step to the previous or next pill, wrapping round. They work while the thread list has the keyboard (click in the list, or move through it with the arrows), so typing a bracket in a message box or the search never changes the filter.
- **Open in New Tab** on a thread's right-click menu (and its ... menu): the thread opens as a tab beside the main panel, in the same tab group, instead of a split you'd then drag across. Picking the thread again anywhere brings its tab to the front, as Open in New Panel does.
- **⌘T** (Ctrl+T off a Mac): the thread in the main panel moves to a tab of its own, and the main panel comes to the front on a new thread with the box ready to type in, as a browser's new tab does.

## Taking it out

Delete `hwt_tabs_filter.rs` and the `// hwt:` lines that name it, and turn `open_thread_in_panel_as` back into the body of `open_thread_in_panel` in thread_panels.rs.
