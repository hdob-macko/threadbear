// hwt: Settings › Folders & icons (Harry, 28 Nov 2026). Not upstream.
// What the thread rows' tiles show: each task's icon (an Event Inbox worker
// sets it from where the failure is) or only its folder's, the folder
// defaults, the fallback, and the icon library itself. The whole setting is
// one JSON object on the runner (`hwt.icons`, runner.json), edited here and
// saved with `hwt.icons.save`. Contract:
// ~/Projects/systems/agent-fleet/threadbear-task-icons-contract.md
use super::{row_with, section, section_with_body, SettingsWindow};
use crate::hwt_task_icons as ti;
use crate::push_button::PushButton;
use crate::sidebar::palette;
use crate::{call, style};
use gpui_kit::component::input::{Textarea, TextareaState};
use gpui_kit::component::{h_flex, v_flex};
use gpui_kit::prelude::*;
use gpui_kit::*;
// The zoom-aware px (style.rs), in place of GPUI's.
use crate::style::px;
use serde_json::{json, Value};

/// The panel's state while the window is open.
#[derive(Default)]
pub(crate) struct FoldersIconsDraft {
    editor: Option<Entity<TextareaState>>,
    filled: bool,
    status: Option<String>,
    saving: bool,
}

const ABOUT: &str = "What each thread's tile shows. Event Inbox workers give their thread a task icon (Fillout, Make, Airtable…) and change it once they find where the failure is. Threads with no task icon use their folder's icon, else Threadbear's normal tile.";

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
        if !self.hwt_icons.filled {
            self.hwt_icons.filled = true;
            self.hwt_fill(&now.raw, window, cx);
        }
        let p = palette(cx);
        let secondary = style::secondary_text(cx);
        let mut sections = Vec::new();

        // What rows show.
        let me = cx.entity().downgrade();
        let mode_button =
            |id: &'static str, label: &'static str, mode: &'static str, cx: &mut Context<Self>| {
                let me = me.clone();
                PushButton::new(id, label, format!("Rows show {label}")).render(
                    cx,
                    move |_, window, cx| {
                        me.update(cx, |this, cx| this.hwt_set_mode(mode, window, cx))
                            .ok();
                    },
                )
            };
        let current_mode = if now.mode == "folder" {
            "Folder icons only"
        } else {
            "Task icons (folder icon if none)"
        };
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
                row_with(
                    div().child("Switch").into_any_element(),
                    h_flex()
                        .gap(px(6.))
                        .child(mode_button("hwt-mode-task", "Task icons", "task", cx))
                        .child(mode_button(
                            "hwt-mode-folder",
                            "Folder icons only",
                            "folder",
                            cx,
                        ))
                        .into_any_element(),
                    cx,
                ),
                row_with(
                    div().child("Folder fallback").into_any_element(),
                    div()
                        .text_color(secondary)
                        .child(if now.folder_fallback.is_empty() {
                            "none (normal tile)".to_string()
                        } else {
                            now.folder_fallback.clone()
                        })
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
        let save = {
            let me = me.clone();
            PushButton::new(
                "hwt-icons-save",
                "Save",
                "Save these icons to the runner".to_string(),
            )
            .render(cx, move |_, _, cx| {
                me.update(cx, |this, cx| this.hwt_save(cx)).ok();
            })
        };
        let reset = {
            let me = me.clone();
            PushButton::new(
                "hwt-icons-reset",
                "Reset to defaults",
                "Put the built-in icons back in the box (Save to keep them)".to_string(),
            )
            .render(cx, move |_, window, cx| {
                me.update(cx, |this, cx| this.hwt_fill(&ti::defaults(), window, cx))
                    .ok();
            })
        };
        let body = v_flex()
            .p(px(12.))
            .gap(px(8.))
            .child(div().text_size(px(11.)).text_color(secondary).child(
                "Library entries: { \"title\", \"picture\" (a bundled mark such as fillout.png, or a full path to a PNG or SVG on this Mac) or \"symbol\" (an SF Symbol) }. folders: path → key. mode: task | folder. folderFallback: a key or \"\".",
            ))
            .when_some(editor, |s, editor| {
                s.child(div().id("settings-hwt-json").child(Textarea::new(&editor).h(px(260.)).appearance(false)))
            })
            .child(h_flex().gap(px(6.)).child(save).child(reset))
            .when_some(self.hwt_icons.status.clone(), |s, status| {
                s.child(div().text_size(px(11.)).text_color(secondary).child(status))
            })
            .when(!now.from_runner, |s| {
                s.child(div().text_size(px(11.)).text_color(secondary).child(
                    "Showing the built-in icons: this runner hasn't sent its own yet.",
                ))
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

    fn hwt_fill(&mut self, raw: &Value, window: &mut Window, cx: &mut Context<Self>) {
        let text = serde_json::to_string_pretty(raw).unwrap_or_default();
        if let Some(editor) = self.hwt_icons.editor.clone() {
            editor.update(cx, |s, cx| s.set_value(text, window, cx));
        }
        cx.notify();
    }

    fn hwt_set_mode(&mut self, mode: &str, window: &mut Window, cx: &mut Context<Self>) {
        let mut raw = ti::current().raw.clone();
        if let Some(o) = raw.as_object_mut() {
            o.insert("mode".into(), json!(mode));
        }
        ti::set(&raw);
        self.hwt_fill(&raw, window, cx);
        self.hwt_send(raw, cx);
    }

    fn hwt_save(&mut self, cx: &mut Context<Self>) {
        let Some(editor) = self.hwt_icons.editor.clone() else {
            return;
        };
        let text = editor.read(cx).value().to_string();
        match serde_json::from_str::<Value>(&text) {
            Ok(v) if v.is_object() => self.hwt_send(v, cx),
            _ => {
                self.hwt_icons.status =
                    Some("That isn't valid JSON (an object), so nothing was saved.".into());
                cx.notify();
            }
        }
    }

    fn hwt_send(&mut self, icons: Value, cx: &mut Context<Self>) {
        if self.hwt_icons.saving {
            return;
        }
        self.hwt_icons.saving = true;
        let client = self.client.clone();
        cx.spawn(async move |this, cx| {
            let res = call(client, "hwt.icons.save", json!({ "icons": icons })).await;
            this.update(cx, |this, cx| {
                this.hwt_icons.saving = false;
                this.hwt_icons.status = Some(match res {
                    Ok(v) => {
                        ti::set(&v["icons"]);
                        "Saved.".into()
                    }
                    Err(e) => format!("Couldn't save: {}", e.message),
                });
                if let Some(app) = this.app.upgrade() {
                    app.update(cx, |_, cx| cx.notify());
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }
}
