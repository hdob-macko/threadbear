// hwt: Harry's tabs (1 Dec 2026). Not upstream: every hook into Mike's files
// is a one-liner marked `// hwt:`. The project filter pills that were here
// came out on 10 Dec 2026: Mike's Inbox grouping by project, folder or
// machine does that job now.
//
// - Open in New Tab on a thread's menu: the thread opens as a tab beside the
//   main panel, rather than a split that then has to be dragged into place.
// - ⌘T (Ctrl+T off a Mac): the open thread moves to a tab of its own and the
//   main panel goes to a new thread, as a browser's new tab does.
use crate::app::Threadbear;
use gpui_kit::prelude::*;
use gpui_kit::*;

actions!(hwt, [NewTab]);

/// ⌘T anywhere in the window.
pub(crate) fn bind_keys(cx: &mut App) {
    let new_tab = if cfg!(target_os = "macos") {
        "cmd-t"
    } else {
        "ctrl-t"
    };
    cx.bind_keys([KeyBinding::new(new_tab, NewTab, Some("Threadbear"))]);
}

impl Threadbear {
    /// Open in New Tab: a thread's own panel, as a tab in the main panel's
    /// group rather than a split beside it.
    pub(crate) fn hwt_open_in_new_tab(&mut self, id: String, cx: &mut Context<Self>) {
        self.open_thread_in_panel_as(id, true, cx);
    }

    /// ⌘T: the thread in the main panel moves to a tab of its own (its
    /// transcript going with it), and the main panel comes to the front on a
    /// new thread with the box ready to type in.
    pub(crate) fn hwt_new_tab(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(id) = self.selected.clone() {
            if !self.has_thread_panel(&id, cx) {
                self.open_thread_in_panel_as(id, true, cx);
            }
        }
        self.dock
            .update(cx, |m, cx| m.select(crate::shell::MAIN, cx));
        if self.selected.is_some() {
            self.new_thread(cx);
        }
        if let Some(composer) = self.composer(cx) {
            composer.update(cx, |c, cx| c.focus(window, cx));
            crate::web_panels::keyboard_to_app(window);
        }
        cx.notify();
    }
}
