// hwt: Harry's project filter and tabs (1 Dec 2026). Not upstream: every hook
// into Mike's files is a one-liner marked `// hwt:`.
//
// - A row of pills over the thread list: All, each project, then each other
//   runner with threads ("Cloud server"). Picking one shows only that
//   project's or runner's threads. `[` and `]` step through them while
//   the list has the keyboard, so they never take a bracket being typed.
// - Open in New Tab on a thread's menu: the thread opens as a tab beside the
//   main panel, rather than a split that then has to be dragged into place.
// - ⌘T (Ctrl+T off a Mac): the open thread moves to a tab of its own and the
//   main panel goes to a new thread, as a browser's new tab does.
use crate::app::Threadbear;
use crate::sidebar::metrics::{CORNER, OUTER_INSET};
use crate::sidebar::Palette;
use crate::style::{self, px};
use crate::tips::Tip as _;
use gpui_kit::component::h_flex;
use gpui_kit::prelude::*;
use gpui_kit::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;
use threadbear_core::inbox::{Section, ThreadSummary};

actions!(hwt, [PreviousProjectFilter, NextProjectFilter, NewTab]);

thread_local! {
    /// The project the list shows, by id; None for All. Kept while the app runs.
    static FILTER: RefCell<Option<String>> = const { RefCell::new(None) };
}

fn current() -> Option<String> {
    FILTER.with(|f| f.borrow().clone())
}

fn set(id: Option<String>) {
    FILTER.with(|f| *f.borrow_mut() = id);
}

/// `[` and `]` in the thread list's own key context (sidebar.rs `LIST_CONTEXT`),
/// and ⌘T anywhere in the window.
pub(crate) fn bind_keys(cx: &mut App, list_context: &'static str) {
    let new_tab = if cfg!(target_os = "macos") {
        "cmd-t"
    } else {
        "ctrl-t"
    };
    cx.bind_keys([
        KeyBinding::new("[", PreviousProjectFilter, Some(list_context)),
        KeyBinding::new("]", NextProjectFilter, Some(list_context)),
        KeyBinding::new(new_tab, NewTab, Some("Threadbear")),
    ]);
}

/// A pill's key: `p:<project id>` for one of this Mac's projects, `r:<runner
/// id>` for another runner's threads (harry-core's, say, which belong to none
/// of this Mac's projects).
fn matches(t: &ThreadSummary, key: &str) -> bool {
    if let Some(runner) = key.strip_prefix("r:") {
        return t.runner_id.as_deref() == Some(runner);
    }
    key.strip_prefix("p:").is_some_and(|id| {
        t.projects
            .as_ref()
            .is_some_and(|ps| ps.iter().any(|p| p.id == id))
    })
}

impl Threadbear {
    /// The pills' order: All, each project that isn't archived, then each
    /// other runner that has threads, by its name ("Cloud server").
    fn hwt_filter_choices(&self) -> Vec<(Option<String>, String)> {
        let mut out = vec![(None, "All".to_string())];
        out.extend(
            self.all_projects
                .iter()
                .filter(|(_, _, archived)| !archived)
                .map(|(id, title, _)| (Some(format!("p:{id}")), title.clone())),
        );
        let mut with_threads: Vec<&str> = Vec::new();
        for t in self.threads.values() {
            if let Some(r) = t.runner_id.as_deref() {
                if !with_threads.contains(&r) {
                    with_threads.push(r);
                }
            }
        }
        out.extend(
            self.remote
                .runners
                .iter()
                .filter(|r| with_threads.contains(&r.id.as_str()))
                .map(|r| (Some(format!("r:{}", r.id)), r.name.clone())),
        );
        out
    }

    /// The filter in force: one whose project or runner went away counts as All.
    fn hwt_filter(&self, choices: &[(Option<String>, String)]) -> Option<String> {
        current().filter(|key| choices.iter().any(|(c, _)| c.as_deref() == Some(key)))
    }

    /// Leaves only the filtered project's or runner's threads in the list's sections.
    pub(crate) fn hwt_filter_sections(
        &self,
        sections: &mut Rc<Vec<Section<Arc<ThreadSummary>>>>,
    ) {
        let Some(key) = self.hwt_filter(&self.hwt_filter_choices()) else {
            return;
        };
        for section in Rc::make_mut(sections) {
            section.rows.retain(|t| matches(t, &key));
        }
    }

    /// `[` (-1) and `]` (+1): the previous or next pill, round the ends.
    pub(crate) fn hwt_step_filter(&mut self, step: isize, cx: &mut Context<Self>) {
        let choices = self.hwt_filter_choices();
        let now = self.hwt_filter(&choices);
        let at = choices.iter().position(|(id, _)| *id == now).unwrap_or(0) as isize;
        let len = choices.len() as isize;
        let next = (at + step).rem_euclid(len) as usize;
        set(choices[next].0.clone());
        cx.notify();
    }

    /// The pills over the list, in the sidebar's own look: the picked one
    /// filled as a selected row is, the rest quiet until hovered. A long row
    /// wraps onto a second line, so every pill stays in sight.
    pub(crate) fn hwt_render_filter_bar(
        &mut self,
        p: &Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let choices = self.hwt_filter_choices();
        let picked = self.hwt_filter(&choices);
        // Threads per pill, not counting archived or hibernating ones: one
        // pass over them all, as there can be well over a thousand.
        let mut counts: HashMap<String, usize> = HashMap::new();
        for t in self
            .threads
            .values()
            .filter(|t| !t.is_archived() && t.snoozed_until.is_none())
        {
            for project in t.projects.iter().flatten() {
                *counts.entry(format!("p:{}", project.id)).or_default() += 1;
            }
            if let Some(r) = t.runner_id.as_deref() {
                *counts.entry(format!("r:{r}")).or_default() += 1;
            }
        }
        let mut bar = h_flex()
            .id("hwt-project-filter")
            .px(px(OUTER_INSET))
            .pt(px(6.))
            .pb(px(2.))
            .gap(px(2.))
            .flex_wrap();
        for (ix, (id, title)) in choices.into_iter().enumerate() {
            let active = id == picked;
            let count = id
                .as_deref()
                .and_then(|id| counts.get(id).copied())
                .unwrap_or(0);
            let tip = match &id {
                None => "Show every thread ([ and ] step through)".to_string(),
                Some(key) if key.starts_with("r:") => {
                    format!("Show only threads on {title} ([ and ] step through)")
                }
                Some(_) => format!("Show only {title} threads ([ and ] step through)"),
            };
            let (fg, secondary, faint, hover, selected) =
                (p.fg, p.secondary, p.faint, p.hover, p.selected);
            let pick = id;
            bar = bar.child(
                h_flex()
                    .id(("hwt-project-filter-pill", ix))
                    .tip(tip)
                    .flex_none()
                    .h(px(24.))
                    .px(px(9.))
                    .gap(px(5.))
                    .items_center()
                    .rounded(px(CORNER - 2.))
                    .text_size(px(style::size::SIDEBAR_PREVIEW))
                    .when(active, |s| s.bg(selected).text_color(fg))
                    .when(!active, |s| {
                        s.text_color(secondary)
                            .hover(move |h| h.bg(hover).text_color(fg))
                    })
                    .child(title)
                    .when(count > 0, |s| {
                        s.child(div().text_color(faint).child(count.to_string()))
                    })
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |_, _, _, cx| {
                            set(pick.clone());
                            cx.notify();
                        }),
                    ),
            );
        }
        bar
    }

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
