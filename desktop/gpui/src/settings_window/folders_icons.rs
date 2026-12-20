// hwt: Settings › Folders & icons (Harry, 28 Nov 2026). Not upstream.
// What the thread rows' tiles show: each task's icon (an Event Inbox worker
// sets it from where the failure is) or only its folder's, the folder
// defaults, the fallback, and the icon library itself. The whole setting is
// one JSON object, edited here and sent with `hwt.icons.save`; the runner
// keeps only what differs from its defaults (docs/hwt-task-icons.md).
use super::{row_with, section, section_with_body, SettingsWindow};
use crate::a11y::A11yRole as _;
use crate::hwt_task_icons as ti;
use crate::sidebar::palette;
use crate::{call, style};
use gpui_kit::base::TestSupportExt as _;
use gpui_kit::component::button::{Button, ButtonVariants as _};
use gpui_kit::component::input::{Textarea, TextareaState};
use gpui_kit::component::{h_flex, v_flex, Disableable as _, Sizable as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
// The zoom-aware px (style.rs), in place of GPUI's.
use crate::style::px;
use serde_json::{json, Value};
use std::sync::Arc;

/// The panel's state while the window is open.
#[derive(Default)]
pub(crate) struct FoldersIconsDraft {
    editor: Option<Entity<TextareaState>>,
    /// The settings the box was last filled from. It fills again when they
    /// change (the runner's news, its first answer, a save), unless it
    /// holds edits not saved yet.
    filled_from: Option<Arc<ti::Settings>>,
    /// The box's text when it was filled or saved: any other is unsaved edits.
    filled_text: String,
    status: Option<String>,
    /// The save on its way, and which button sent it.
    saving: Option<Saving>,
}

#[derive(Clone, Copy, PartialEq)]
enum Saving {
    Mode(&'static str),
    Edit,
}

const ABOUT: &str = "What each thread's tile shows. Event Inbox workers give their thread a task icon (Fillout, Make, Airtable…) and change it once they find where the failure is. Threads with no task icon use their folder's icon, else Threadbear's normal tile.";

const HELP: &str = "Library entries: { \"title\", \"picture\", \"symbol\" }. A picture is one shipped with the app (full/fillout.png for the square app icons, fillout.png for the cut-out marks), a file you put in the hwt-icons folder, or a full path to a PNG or SVG on this Mac, 2 MB at most. The symbol (an SF Symbol) is drawn when there's no picture. folders: path → key. mode: task | folder. folderFallback: the key drawn when a folder's key isn't in the library, or \"\" for the normal tile. Save keeps only what differs from the runner's defaults, so new default icons still arrive; a default left out of library or folders stays removed.";

const SAVING_TIP: &str = "Saving to the runner";
const WAIT_TIP: &str = "Wait for the save on its way to finish";
const RESET_TIP: &str = "Put the default icons back in the box (Save to keep them)";

/// What one of the panel's buttons shows: its tip, whether its save is on its
/// way (it spins), and whether it takes no clicks (greyed out). The panel
/// draws it and the automation dump reports it from the same.
struct ButtonLook {
    tip: String,
    sending: bool,
    idle: bool,
}

/// A mode button. The mode showing can't be picked again; while a save is on
/// its way nothing else is sent.
fn mode_look(
    saving: Option<Saving>,
    showing_mode: &str,
    label: &str,
    mode: &'static str,
) -> ButtonLook {
    let showing = (mode == "folder") == (showing_mode == "folder");
    let sending = saving == Some(Saving::Mode(mode));
    let tip = if sending {
        SAVING_TIP.to_string()
    } else if saving.is_some() {
        WAIT_TIP.to_string()
    } else if showing {
        format!("Rows already show {label}")
    } else {
        format!("Rows show {label}")
    };
    ButtonLook {
        tip,
        sending,
        idle: !sending && (saving.is_some() || showing),
    }
}

fn save_look(saving: Option<Saving>) -> ButtonLook {
    let sending = saving == Some(Saving::Edit);
    let tip = if sending {
        SAVING_TIP
    } else if saving.is_some() {
        WAIT_TIP
    } else {
        "Save these icons to the runner"
    };
    ButtonLook {
        tip: tip.to_string(),
        sending,
        idle: saving.is_some() && !sending,
    }
}

/// The words after "Rows show".
fn rows_show(mode: &str) -> &'static str {
    if mode == "folder" {
        "Folder icons only"
    } else {
        "Task icons (folder icon if none)"
    }
}

/// The words after "Folder fallback".
fn fallback_words(fallback: &str) -> String {
    if fallback.is_empty() {
        "none (normal tile)".to_string()
    } else {
        fallback.to_string()
    }
}

impl SettingsWindow {
    pub(super) fn render_folders_icons(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Vec<AnyElement> {
        let now = ti::current();
        if self.hwt_icons.editor.is_none() {
            self.hwt_icons.editor = Some(cx.new(|cx| TextareaState::new(window, cx)));
        }
        self.hwt_follow(&now, window, cx);
        let p = palette(cx);
        let secondary = style::secondary_text(cx);
        let saving = self.hwt_icons.saving;
        let mut sections = Vec::new();

        // What rows show (mode_look).
        let mut mode_button = |id: &'static str, label: &'static str, mode: &'static str| {
            let look = mode_look(saving, &now.mode, label, mode);
            self.hwt_button(
                id,
                label,
                look.tip,
                (look.sending, look.idle),
                cx,
                move |this, _, cx| this.hwt_set_mode(mode, cx),
            )
        };
        let switch = h_flex()
            .gap(px(6.))
            .child(mode_button("hwt-mode-task", "Task icons", "task"))
            .child(mode_button(
                "hwt-mode-folder",
                "Folder icons only",
                "folder",
            ))
            .into_any_element();
        let current_mode = rows_show(&now.mode);
        sections.push(section(
            "settings-hwt-mode",
            "Folders & icons",
            ABOUT,
            "",
            vec![
                row_with(
                    div().child("Rows show").into_any_element(),
                    div()
                        .text_color(secondary)
                        .child(current_mode)
                        .into_any_element(),
                    cx,
                ),
                row_with(div().child("Switch").into_any_element(), switch, cx),
                row_with(
                    div().child("Folder fallback").into_any_element(),
                    div()
                        .text_color(secondary)
                        .child(fallback_words(&now.folder_fallback))
                        .into_any_element(),
                    cx,
                ),
            ],
            cx,
        ));

        // Folder defaults.
        let mut folder_rows: Vec<AnyElement> = Vec::new();
        for (path, key) in &now.folders {
            let entry = now
                .library
                .iter()
                .find(|(k, _)| k == key)
                .map(|(_, e)| e.clone());
            let face = entry
                .as_ref()
                .and_then(|e| ti::preview(e, 20., p.tile, p.secondary))
                .unwrap_or_else(|| div().size(px(20.)).into_any_element());
            folder_rows.push(row_with(
                h_flex()
                    .gap(px(8.))
                    .items_center()
                    .child(face)
                    .child(path.clone())
                    .into_any_element(),
                div()
                    .text_color(secondary)
                    .child(key.clone())
                    .into_any_element(),
                cx,
            ));
        }
        if folder_rows.is_empty() {
            folder_rows.push(row_with(
                div()
                    .text_color(secondary)
                    .child("No folder defaults")
                    .into_any_element(),
                div().into_any_element(),
                cx,
            ));
        }
        sections.push(section(
            "settings-hwt-folders",
            "Folder icons",
            "A folder's threads show this when they have no task icon of their own.",
            "",
            folder_rows,
            cx,
        ));

        // The library.
        let mut lib_rows: Vec<AnyElement> = Vec::new();
        for (key, e) in &now.library {
            let face = ti::preview(e, 20., p.tile, p.secondary)
                .unwrap_or_else(|| div().size(px(20.)).into_any_element());
            lib_rows.push(row_with(
                h_flex()
                    .gap(px(8.))
                    .items_center()
                    .child(face)
                    .child(e.title.clone())
                    .into_any_element(),
                div()
                    .text_color(secondary)
                    .child(key.clone())
                    .into_any_element(),
                cx,
            ));
        }
        sections.push(section(
            "settings-hwt-library",
            "Icon library",
            "Workers set these keys with `tb icon <thread> <key>`; `tb icons list` prints the live list.",
            "",
            lib_rows,
            cx,
        ));

        // Edit: the whole setting as JSON (add, change or remove icons and folders).
        let editor = self.hwt_icons.editor.clone();
        let save_state = save_look(saving);
        let save = self.hwt_button(
            "hwt-icons-save",
            "Save",
            save_state.tip,
            (save_state.sending, save_state.idle),
            cx,
            |this, _, cx| this.hwt_save(cx),
        );
        let reset = self.hwt_button(
            "hwt-icons-reset",
            "Reset to defaults",
            RESET_TIP.to_string(),
            (false, false),
            cx,
            |this, window, cx| this.hwt_put(&ti::defaults(), window, cx),
        );
        let body = v_flex()
            .p(px(12.))
            .gap(px(8.))
            .child(div().text_size(px(11.)).text_color(secondary).child(HELP))
            .when_some(editor, |s, editor| {
                s.child(
                    div()
                        .id("settings-hwt-json")
                        .child(Textarea::new(&editor).h(px(260.)).appearance(false)),
                )
            })
            .child(h_flex().gap(px(6.)).child(save).child(reset))
            .when_some(self.hwt_icons.status.clone(), |s, status| {
                s.child(div().text_size(px(11.)).text_color(secondary).child(status))
            })
            .when(!now.from_runner, |s| {
                s.child(
                    div()
                        .text_size(px(11.))
                        .text_color(secondary)
                        .child("Showing the built-in icons: this runner hasn't sent its own yet."),
                )
            })
            .into_any_element();
        sections.push(section_with_body(
            "settings-hwt-edit",
            "Edit icons",
            "",
            "",
            body,
            cx,
        ));
        sections
    }

    /// A small kit button, with `(sending, idle)`: spinning while its save
    /// is on its way, greyed out while it can't be used, saying why in `tip`.
    fn hwt_button(
        &self,
        id: &'static str,
        label: &'static str,
        tip: String,
        (sending, idle): (bool, bool),
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Window, &mut Context<Self>) + 'static,
    ) -> AnyElement {
        div()
            .id(SharedString::from(format!("{id}-holder")))
            .test_support()
            .a11y_role(Role::GenericContainer)
            .aria_label(tip.clone())
            .flex_none()
            .child(
                Button::new(id)
                    .label(label)
                    .small()
                    .secondary()
                    .loading(sending)
                    .disabled(idle)
                    .tooltip(tip)
                    .on_click(cx.listener(move |this, _, window, cx| action(this, window, cx))),
            )
            .into_any_element()
    }

    /// The panel as it last drew, for the automation dump
    /// (features/steps/hwt-folders-icons.steps.ts): what it showed from the
    /// settings it last followed (so a change it shows has been through its
    /// refill of the box), its box and the line under it, and its buttons.
    /// Null unless it's the tab showing.
    #[cfg(feature = "automation")]
    pub(super) fn hwt_icons_dump(&self, cx: &App) -> Value {
        let drawn = self
            .hwt_icons
            .filled_from
            .as_ref()
            .filter(|_| self.tab == super::Tab::FoldersIcons);
        let Some(now) = drawn else {
            return Value::Null;
        };
        let saving = self.hwt_icons.saving;
        let button = |label: &str, look: ButtonLook| json!({ "label": label, "tip": look.tip, "disabled": look.idle, "loading": look.sending });
        json!({
            "rowsShow": rows_show(&now.mode),
            "fallback": fallback_words(&now.folder_fallback),
            "folders": now.folders.iter().map(|(path, key)| json!({ "path": path, "key": key })).collect::<Vec<_>>(),
            "library": now.library.iter().map(|(key, e)| json!({ "key": key, "title": e.title })).collect::<Vec<_>>(),
            "box": self.hwt_text(cx),
            "status": self.hwt_icons.status,
            "builtIn": !now.from_runner,
            "buttons": [
                button("Task icons", mode_look(saving, &now.mode, "Task icons", "task")),
                button("Folder icons only", mode_look(saving, &now.mode, "Folder icons only", "folder")),
                button("Save", save_look(saving)),
                button("Reset to defaults", ButtonLook { tip: RESET_TIP.to_string(), sending: false, idle: false }),
            ],
        })
    }

    /// Fills the box again when the settings have changed since it was last
    /// filled, unless it holds edits not saved yet.
    fn hwt_follow(&mut self, now: &Arc<ti::Settings>, window: &mut Window, cx: &mut Context<Self>) {
        let draft = &self.hwt_icons;
        if draft
            .filled_from
            .as_ref()
            .is_some_and(|f| Arc::ptr_eq(f, now))
        {
            return;
        }
        let edited = draft.filled_from.is_some() && self.hwt_text(cx) != draft.filled_text;
        self.hwt_icons.filled_from = Some(now.clone());
        if !edited {
            self.hwt_put(&now.raw, window, cx);
            self.hwt_icons.filled_text = self.hwt_text(cx);
        }
    }

    fn hwt_text(&self, cx: &App) -> String {
        self.hwt_icons
            .editor
            .as_ref()
            .map(|e| e.read(cx).value().to_string())
            .unwrap_or_default()
    }

    /// Puts settings in the box, as unsaved edits until they're saved.
    fn hwt_put(&mut self, raw: &Value, window: &mut Window, cx: &mut Context<Self>) {
        let text = serde_json::to_string_pretty(raw).unwrap_or_default();
        if let Some(editor) = self.hwt_icons.editor.clone() {
            editor.update(cx, |s, cx| s.set_value(text, window, cx));
        }
        cx.notify();
    }

    fn hwt_set_mode(&mut self, mode: &'static str, cx: &mut Context<Self>) {
        let mut raw = ti::current().raw.clone();
        if let Some(o) = raw.as_object_mut() {
            o.insert("mode".into(), json!(mode));
        }
        self.hwt_send(raw, Saving::Mode(mode), None, cx);
    }

    fn hwt_save(&mut self, cx: &mut Context<Self>) {
        let text = self.hwt_text(cx);
        match serde_json::from_str::<Value>(&text) {
            Ok(v) if v.is_object() => self.hwt_send(v, Saving::Edit, Some(text), cx),
            _ => {
                self.hwt_icons.status =
                    Some("That isn't valid JSON (an object), so nothing was saved.".into());
                cx.notify();
            }
        }
    }

    /// Shows `icons` on the rows and in the panel at once, and puts back what
    /// was there, with the error, if the runner refuses them. `text` is the
    /// box's, when that's what was saved.
    fn hwt_send(
        &mut self,
        icons: Value,
        which: Saving,
        text: Option<String>,
        cx: &mut Context<Self>,
    ) {
        if self.hwt_icons.saving.is_some() {
            return;
        }
        self.hwt_icons.saving = Some(which);
        self.hwt_icons.status = None;
        let (before, shown) = ti::show_unsaved(&icons);
        let app = self.app.clone();
        app.update(cx, |_, cx| cx.notify()).ok();
        let client = self.client.clone();
        cx.notify();
        cx.spawn(async move |this, cx| {
            let res = call(client, "hwt.icons.save", json!({ "icons": icons })).await;
            let status = match &res {
                Ok(_) => "Saved.".to_string(),
                Err(e) => format!("Couldn't save, so it's back as it was: {}", e.message),
            };
            this.update(cx, |this, _| {
                this.hwt_icons.saving = None;
                this.hwt_icons.status = Some(status);
                if let (Ok(_), Some(text)) = (&res, text) {
                    // Saved, so the runner's answer may fill the box.
                    this.hwt_icons.filled_text = text;
                }
            })
            .ok();
            // The rows follow whether or not this window is still open.
            match res {
                Ok(v) => ti::set(&v["icons"]),
                Err(_) => ti::put_back(&shown, before),
            }
            app.update(cx, |_, cx| cx.notify()).ok();
            this.update(cx, |_, cx| cx.notify()).ok();
        })
        .detach();
    }
}
