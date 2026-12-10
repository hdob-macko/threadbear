// hwt: Harry's task icons (28 Nov 2026). Not upstream: every hook into Mike's
// files is a one-liner marked `// hwt:`. Contract:
// ~/Projects/systems/agent-fleet/threadbear-task-icons-contract.md
//
// A thread's row tile shows the TYPE of task: `startedBy.icon = "hwt:<key>"`
// (set by `tb new --task-icon` or `tb icon <id> <key>`), else its folder's
// default (the Event Inbox worker folder → "event-inbox"), else the normal
// tile. The settings (library, folders, mode, folder fallback) come from the
// Mac runner's `hwt.icons.get` and `hwt.icons.updated`; an older runner
// without them falls back to the built-in defaults below, never an error.
use crate::app::Threadbear;
use crate::{call, icons};
use gpui_kit::component::Sizable as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use threadbear_core::inbox::ThreadSummary;
// The zoom-aware px (style.rs), in place of GPUI's.
use crate::style::px;

/// The built-in settings, used until (or unless) the runner answers.
pub(crate) fn defaults() -> Value {
    json!({
        "mode": "task",
        "folderFallback": "folder",
        "folders": { "/home/harry/event-inbox-worker": "event-inbox" },
        "library": {
            "event-inbox": { "title": "Event Inbox", "symbol": "tray.full" },
            "fillout":  { "title": "Fillout",  "picture": "fillout.png" },
            "make":     { "title": "Make",     "picture": "make.png" },
            "n8n":      { "title": "n8n",      "picture": "n8n.png" },
            "airtable": { "title": "Airtable", "picture": "airtable.png" },
            "zite":     { "title": "Zite",     "symbol": "square.stack.3d.up" },
            "splose":   { "title": "Splose",   "symbol": "cross.case" },
            "stripe":   { "title": "Stripe",   "picture": "stripe.png" },
            "missive":  { "title": "Missive",  "symbol": "envelope.badge" },
            "gmail":    { "title": "Gmail",    "picture": "gmail.png" },
            "slack":    { "title": "Slack",    "picture": "slack.png" },
            "aircall":  { "title": "Aircall",  "symbol": "phone" },
            "whatsapp": { "title": "WhatsApp", "picture": "whatsapp.png" },
            "calendar": { "title": "Booking / Calendar", "picture": "googlecalendar.png" },
            "github":   { "title": "GitHub",   "picture": "github.png" },
            "executor": { "title": "Executor", "symbol": "bolt.horizontal" },
            "folder":   { "title": "Folder",   "symbol": "folder" }
        }
    })
}

/// The brand marks shipped in the app (shared/hwt-icons, simple-icons CC0),
/// by file stem: a library entry naming `fillout.png` or `fillout.svg` finds
/// `fillout`. Written to the data folder once, so the picture loader can read
/// them as files.
const BUNDLED: &[(&str, &[u8])] = &[
    (
        "fillout",
        include_bytes!("../../../shared/hwt-icons/fillout.svg"),
    ),
    ("make", include_bytes!("../../../shared/hwt-icons/make.svg")),
    ("n8n", include_bytes!("../../../shared/hwt-icons/n8n.svg")),
    (
        "airtable",
        include_bytes!("../../../shared/hwt-icons/airtable.svg"),
    ),
    (
        "stripe",
        include_bytes!("../../../shared/hwt-icons/stripe.svg"),
    ),
    (
        "gmail",
        include_bytes!("../../../shared/hwt-icons/gmail.svg"),
    ),
    (
        "slack",
        include_bytes!("../../../shared/hwt-icons/slack.svg"),
    ),
    (
        "whatsapp",
        include_bytes!("../../../shared/hwt-icons/whatsapp.svg"),
    ),
    (
        "googlecalendar",
        include_bytes!("../../../shared/hwt-icons/googlecalendar.svg"),
    ),
    (
        "github",
        include_bytes!("../../../shared/hwt-icons/github.svg"),
    ),
];

/// SF Symbols the bundled set doesn't have yet, drawn as the nearest one it has.
fn symbol_alias(name: &str) -> &str {
    match name {
        "tray.full" | "tray.and.arrow.down" => "tray",
        "cross.case" | "cross" | "stethoscope" => "heart",
        "envelope.badge" | "envelope" | "envelope.fill" => "paperplane",
        "phone" | "phone.fill" => "bell",
        "bolt.horizontal" | "bolt.fill" => "bolt",
        other => other,
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Entry {
    pub(crate) title: String,
    pub(crate) picture: Option<String>,
    pub(crate) symbol: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct Settings {
    pub(crate) raw: Value,
    pub(crate) mode: String,
    pub(crate) folder_fallback: String,
    pub(crate) folders: Vec<(String, String)>,
    pub(crate) library: Vec<(String, Entry)>,
    /// The runner answered `hwt.icons.get` (false: built-in defaults).
    pub(crate) from_runner: bool,
}

static SETTINGS: RwLock<Option<Settings>> = RwLock::new(None);

fn parse(raw: &Value, from_runner: bool) -> Settings {
    let base = defaults();
    let v = if raw.is_object() { raw } else { &base };
    let s = |k: &str, d: &str| v[k].as_str().unwrap_or(d).to_string();
    let mut folders: Vec<(String, String)> = v["folders"]
        .as_object()
        .map(|m| {
            m.iter()
                .filter_map(|(p, k)| Some((p.clone(), k.as_str()?.to_string())))
                .collect()
        })
        .unwrap_or_default();
    folders.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
    let library = v["library"]
        .as_object()
        .map(|m| {
            m.iter()
                .map(|(k, e)| {
                    let opt = |f: &str| e[f].as_str().filter(|x| !x.is_empty()).map(str::to_string);
                    (
                        k.clone(),
                        Entry {
                            title: opt("title").unwrap_or_else(|| k.clone()),
                            picture: opt("picture"),
                            symbol: opt("symbol"),
                        },
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    Settings {
        raw: v.clone(),
        mode: s("mode", "task"),
        folder_fallback: s("folderFallback", ""),
        folders,
        library,
        from_runner,
    }
}

/// The settings as they stand (built-in defaults before the runner answers).
pub(crate) fn current() -> Settings {
    if let Some(s) = SETTINGS.read().ok().and_then(|g| g.clone()) {
        return s;
    }
    parse(&Value::Null, false)
}

/// `hwt.icons.get`'s answer or `hwt.icons.updated`'s `icons`.
pub(crate) fn set(icons: &Value) {
    if let Ok(mut g) = SETTINGS.write() {
        *g = Some(parse(icons, icons.is_object()));
    }
}

/// On connect (and when projects change): ask the Mac runner for the settings.
/// A runner without them (-32601) leaves the built-in defaults in place.
pub(crate) fn load(client: Arc<threadbear_client::runner::Client>, cx: &mut Context<Threadbear>) {
    cx.spawn(async move |this, cx| {
        if let Ok(v) = call(client, "hwt.icons.get", json!({})).await {
            set(&v["icons"]);
            this.update(cx, |_, cx| cx.notify()).ok();
        }
    })
    .detach();
}

fn bundled_dir() -> Option<PathBuf> {
    let home = std::env::var("HOME").ok().filter(|h| !h.is_empty())?;
    Some(PathBuf::from(home).join("Library/Application Support/Threadbear/hwt-icons"))
}

/// A picture name to a file the loader can read: an absolute path as it is,
/// else a bundled mark by its stem (written out once), else a file of that
/// name in the hwt-icons folder (one Harry added himself).
fn picture_path(name: &str) -> Option<String> {
    if name.starts_with('/') {
        return std::path::Path::new(name)
            .exists()
            .then(|| name.to_string());
    }
    let dir = bundled_dir()?;
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
    if let Some((_, bytes)) = BUNDLED.iter().find(|(k, _)| *k == stem) {
        let path = dir.join(format!("{stem}.svg"));
        if !path.exists() {
            let _ = std::fs::create_dir_all(&dir);
            let _ = threadbear_core::private_file::write(&path, bytes);
        }
        return Some(path.to_string_lossy().into_owned());
    }
    let own = dir.join(name);
    own.exists().then(|| own.to_string_lossy().into_owned())
}

pub(crate) enum Look {
    Picture(String),
    Symbol(String),
}

fn look_of(e: &Entry) -> Option<Look> {
    if let Some(path) = e.picture.as_deref().and_then(picture_path) {
        return Some(Look::Picture(path));
    }
    let sym = symbol_alias(e.symbol.as_deref()?);
    icons::try_symbol(sym).map(|_| Look::Symbol(sym.to_string()))
}

/// The key a thread carries: `startedBy.icon` = "hwt:<key>".
pub(crate) fn task_key(t: &ThreadSummary) -> Option<String> {
    let icon = t.started_by.as_ref()?.get("icon")?.as_str()?;
    icon.strip_prefix("hwt:")
        .filter(|k| !k.is_empty())
        .map(str::to_string)
}

fn folder_key(s: &Settings, cwd: &str) -> Option<String> {
    s.folders
        .iter()
        .find(|(p, _)| {
            let p = p.trim_end_matches('/');
            cwd == p || cwd.starts_with(&format!("{p}/"))
        })
        .map(|(_, k)| k.clone())
}

/// What a thread's tile shows, if not the normal one: its task icon (task
/// mode), else its folder's icon (falling back to the folder fallback when the
/// folder names a key the library doesn't have). Threads with neither (Harry's
/// own conversations) keep Threadbear's normal tile.
pub(crate) fn resolve(t: &ThreadSummary) -> Option<Look> {
    let s = current();
    let find = |k: &str| {
        s.library
            .iter()
            .find(|(key, _)| key == k)
            .map(|(_, e)| e.clone())
    };
    if s.mode == "task" {
        if let Some(e) = task_key(t).as_deref().and_then(find) {
            if let Some(l) = look_of(&e) {
                return Some(l);
            }
        }
    }
    let key = folder_key(&s, &t.cwd)?;
    find(&key)
        .or_else(|| find(&s.folder_fallback))
        .as_ref()
        .and_then(look_of)
}

/// The tile's face for a thread with a task or folder icon: the brand mark on
/// the tile's fill, or the symbol tinted as the app's own tiles are.
pub(crate) fn tile_face(
    t: &ThreadSummary,
    side: f32,
    radius: f32,
    fill: Hsla,
    tint: Hsla,
) -> Option<AnyElement> {
    let look = resolve(t)?;
    Some(face(look, side, radius, fill, tint))
}

pub(crate) fn face(look: Look, side: f32, radius: f32, fill: Hsla, tint: Hsla) -> AnyElement {
    let inner: AnyElement = match look {
        Look::Picture(path) => img(crate::fit_picture::icon_source(&path))
            .size(px(side * 0.62))
            .object_fit(ObjectFit::Contain)
            .into_any_element(),
        Look::Symbol(sym) => icons::symbol(&sym)
            .with_size(px(side * 0.55))
            .text_color(tint)
            .into_any_element(),
    };
    div()
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .size(px(side))
        .rounded(px(radius))
        .bg(fill)
        .child(inner)
        .into_any_element()
}

/// One library entry's face, for Settings › Folders & icons.
pub(crate) fn preview(e: &Entry, side: f32, fill: Hsla, tint: Hsla) -> Option<AnyElement> {
    look_of(e).map(|l| face(l, side, side * 0.3, fill, tint))
}

#[allow(dead_code)]
pub(crate) fn library_map() -> HashMap<String, Entry> {
    current().library.into_iter().collect()
}
