// hwt: Harry's task icons (28 Nov 2026; docs/hwt-task-icons.md). Not
// upstream: every hook into Mike's files is a one-liner marked `// hwt:`.
//
// A thread's row tile shows the TYPE of task: `startedBy.icon = "hwt:<key>"`
// (set by `tb new --task-icon` or `tb icon <id> <key>`), else its folder's
// default (the Event Inbox worker folders → "event-inbox"), else the normal
// tile. The settings (library, folders, mode, folder fallback) come from the
// Mac runner's `hwt.icons.get` and `hwt.icons.updated`; an older runner
// without them falls back to the built-in copy below, never an error.
use crate::app::Threadbear;
use crate::{call, icons};
use gpui_kit::component::Sizable as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, RwLock};
use threadbear_core::inbox::ThreadSummary;
// The zoom-aware px (style.rs), in place of GPUI's.
use crate::style::px;

/// The runner's defaults as this app was built with them, used until (or
/// unless) the runner answers. runner/src/hwt/task-icons.ts is the one copy:
/// hwt-task-icons.test.ts fails when this file drifts from it.
static BUILT_IN: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../shared/hwt-icons/defaults.json"))
        .unwrap_or(Value::Null)
});

/// The pictures shipped in the app, by the name a library entry gives: the
/// square app icons (shared/hwt-icons/full) as `full/<file>`, the cut-out
/// marks (shared/hwt-icons, simple-icons CC0) as `<name>.svg`.
const BUNDLED: &[(&str, &[u8])] = &[
    (
        "full/aircall.png",
        include_bytes!("../../../shared/hwt-icons/full/aircall.png"),
    ),
    (
        "full/airtable.png",
        include_bytes!("../../../shared/hwt-icons/full/airtable.png"),
    ),
    (
        "full/calendar.png",
        include_bytes!("../../../shared/hwt-icons/full/calendar.png"),
    ),
    (
        "full/executor.png",
        include_bytes!("../../../shared/hwt-icons/full/executor.png"),
    ),
    (
        "full/fillout.png",
        include_bytes!("../../../shared/hwt-icons/full/fillout.png"),
    ),
    (
        "full/github.png",
        include_bytes!("../../../shared/hwt-icons/full/github.png"),
    ),
    (
        "full/gmail.png",
        include_bytes!("../../../shared/hwt-icons/full/gmail.png"),
    ),
    (
        "full/make.png",
        include_bytes!("../../../shared/hwt-icons/full/make.png"),
    ),
    (
        "full/missive.png",
        include_bytes!("../../../shared/hwt-icons/full/missive.png"),
    ),
    (
        "full/n8n.png",
        include_bytes!("../../../shared/hwt-icons/full/n8n.png"),
    ),
    (
        "full/slack.png",
        include_bytes!("../../../shared/hwt-icons/full/slack.png"),
    ),
    (
        "full/splose.png",
        include_bytes!("../../../shared/hwt-icons/full/splose.png"),
    ),
    (
        "full/stripe.png",
        include_bytes!("../../../shared/hwt-icons/full/stripe.png"),
    ),
    (
        "full/whatsapp.png",
        include_bytes!("../../../shared/hwt-icons/full/whatsapp.png"),
    ),
    (
        "full/zite.svg",
        include_bytes!("../../../shared/hwt-icons/full/zite.svg"),
    ),
    (
        "airtable.svg",
        include_bytes!("../../../shared/hwt-icons/airtable.svg"),
    ),
    (
        "fillout.svg",
        include_bytes!("../../../shared/hwt-icons/fillout.svg"),
    ),
    (
        "github.svg",
        include_bytes!("../../../shared/hwt-icons/github.svg"),
    ),
    (
        "gmail.svg",
        include_bytes!("../../../shared/hwt-icons/gmail.svg"),
    ),
    (
        "googlecalendar.svg",
        include_bytes!("../../../shared/hwt-icons/googlecalendar.svg"),
    ),
    (
        "make.svg",
        include_bytes!("../../../shared/hwt-icons/make.svg"),
    ),
    (
        "n8n.svg",
        include_bytes!("../../../shared/hwt-icons/n8n.svg"),
    ),
    (
        "slack.svg",
        include_bytes!("../../../shared/hwt-icons/slack.svg"),
    ),
    (
        "stripe.svg",
        include_bytes!("../../../shared/hwt-icons/stripe.svg"),
    ),
    (
        "whatsapp.svg",
        include_bytes!("../../../shared/hwt-icons/whatsapp.svg"),
    ),
];

/// The app's own folder inside hwt-icons, where the bundled pictures are
/// written for the picture loader to read. Harry's own pictures live in
/// hwt-icons and hwt-icons/full, which the app never writes.
const BUNDLED_DIR: &str = ".bundled";

/// A picture bigger than this isn't drawn (a tile is a few points across):
/// a huge file, or a device such as /dev/zero, would stall the image loader.
const MAX_PICTURE: u64 = 2 * 1024 * 1024;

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

#[derive(Debug)]
pub(crate) struct Settings {
    pub(crate) raw: Value,
    pub(crate) mode: String,
    pub(crate) folder_fallback: String,
    /// Longest path first, so the first match is the longest.
    pub(crate) folders: Vec<(String, String)>,
    pub(crate) library: Vec<(String, Entry)>,
    /// The runner answered `hwt.icons.get` (false: built-in defaults).
    pub(crate) from_runner: bool,
}

impl Settings {
    fn entry(&self, key: &str) -> Option<&Entry> {
        self.library.iter().find(|(k, _)| k == key).map(|(_, e)| e)
    }
}

/// The settings showing, shared rather than copied: every tile reads them.
static SETTINGS: RwLock<Option<Arc<Settings>>> = RwLock::new(None);
static BUILT_IN_SETTINGS: LazyLock<Arc<Settings>> =
    LazyLock::new(|| Arc::new(parse(&Value::Null, false)));
/// The runner's defaults (`hwt.icons.get`'s `defaults`), for the panel's
/// "Reset to defaults".
static RUNNER_DEFAULTS: RwLock<Option<Value>> = RwLock::new(None);
/// Each picture name's file, as found since the settings last changed.
static PICTURES: LazyLock<Mutex<HashMap<String, Option<String>>>> = LazyLock::new(Default::default);

fn parse(raw: &Value, from_runner: bool) -> Settings {
    let v = if raw.is_object() { raw } else { &*BUILT_IN };
    let s = |k: &str, d: &str| v[k].as_str().unwrap_or(d).to_string();
    let mut folders: Vec<(String, String)> = v["folders"]
        .as_object()
        .map(|m| {
            m.iter()
                .filter_map(|(p, k)| Some((p.clone(), k.as_str()?.to_string())))
                .collect()
        })
        .unwrap_or_default();
    folders.sort_by_key(|a| std::cmp::Reverse(a.0.len()));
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

/// The settings as they stand (the built-in copy before the runner answers).
pub(crate) fn current() -> Arc<Settings> {
    let held = SETTINGS.read().unwrap_or_else(|e| e.into_inner()).clone();
    held.unwrap_or_else(|| BUILT_IN_SETTINGS.clone())
}

fn show(settings: Arc<Settings>) {
    *SETTINGS.write().unwrap_or_else(|e| e.into_inner()) = Some(settings);
    forget_pictures();
}

/// `hwt.icons.get`'s answer or `hwt.icons.updated`'s `icons`.
pub(crate) fn set(icons: &Value) {
    show(Arc::new(parse(icons, icons.is_object())));
}

/// Shows `icons` at once, ahead of the runner saving them (the panel's
/// buttons). Gives back what was showing and what is now, for `put_back`.
pub(crate) fn show_unsaved(icons: &Value) -> (Arc<Settings>, Arc<Settings>) {
    let before = current();
    let shown = Arc::new(parse(icons, before.from_runner));
    show(shown.clone());
    (before, shown)
}

/// After a save failed: `before` again, unless the runner's own news has
/// replaced what the save showed.
pub(crate) fn put_back(shown: &Arc<Settings>, before: Arc<Settings>) {
    let mut held = SETTINGS.write().unwrap_or_else(|e| e.into_inner());
    if held.as_ref().is_some_and(|s| Arc::ptr_eq(s, shown)) {
        *held = Some(before);
        drop(held);
        forget_pictures();
    }
}

/// What the panel's "Reset to defaults" puts in its box: the runner's
/// defaults, or the built-in copy when the runner didn't send them.
pub(crate) fn defaults() -> Value {
    let runner = RUNNER_DEFAULTS
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    runner.unwrap_or_else(|| BUILT_IN.clone())
}

/// On connect: ask the Mac runner for the settings and its defaults, and
/// write out the bundled pictures (once a run). A runner without them
/// (-32601) leaves the built-in copy in place. `hwt.icons.updated` keeps
/// them current after that.
pub(crate) fn load(client: Arc<threadbear_client::runner::Client>, cx: &mut Context<Threadbear>) {
    write_bundled_once(cx);
    cx.spawn(async move |this, cx| {
        if let Ok(v) = call(client, "hwt.icons.get", json!({})).await {
            let defaults = v["defaults"].is_object().then(|| v["defaults"].clone());
            *RUNNER_DEFAULTS.write().unwrap_or_else(|e| e.into_inner()) = defaults;
            set(&v["icons"]);
            this.update(cx, |_, cx| cx.notify()).ok();
        }
    })
    .detach();
}

/// The hwt-icons folder: Harry's own pictures, and the app's `.bundled`.
fn icons_dir() -> Option<&'static Path> {
    static DIR: LazyLock<Option<PathBuf>> = LazyLock::new(|| {
        let home = std::env::var("HOME").ok().filter(|h| !h.is_empty())?;
        Some(PathBuf::from(home).join("Library/Application Support/Threadbear/hwt-icons"))
    });
    DIR.as_deref()
}

/// Writes the bundled pictures out once a run, off the main thread, then
/// finds the pictures again: one that wasn't there yet (the first run) or
/// was an older app's draws as it is now.
fn write_bundled_once(cx: &mut Context<Threadbear>) {
    static STARTED: AtomicBool = AtomicBool::new(false);
    let Some(root) = icons_dir() else {
        return;
    };
    if STARTED.swap(true, Ordering::Relaxed) {
        return;
    }
    let root = root.to_path_buf();
    let write = cx.background_spawn(async move { write_bundled(&root) });
    cx.spawn(async move |this, cx| {
        write.await;
        forget_pictures();
        this.update(cx, |_, cx| cx.notify()).ok();
    })
    .detach();
}

/// Writes each bundled picture into `root`/.bundled whose bytes there differ
/// (not there yet, or an older app's).
fn write_bundled(root: &Path) {
    let dir = root.join(BUNDLED_DIR);
    for (name, bytes) in BUNDLED {
        let path = dir.join(name);
        if std::fs::read(&path).ok().as_deref() != Some(*bytes) {
            let _ = threadbear_core::private_file::write(&path, bytes);
        }
    }
}

fn forget_pictures() {
    PICTURES.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

/// A picture name's file, looked for once each time the settings change.
fn picture_path(name: &str) -> Option<String> {
    let mut found = PICTURES.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(path) = found.get(name) {
        return path.clone();
    }
    let path = find_picture(icons_dir(), name).map(|p| p.to_string_lossy().into_owned());
    found.insert(name.to_string(), path.clone());
    path
}

/// A picture name to a file the loader can read, `root` being the hwt-icons
/// folder. In order: an absolute path; a bundled picture by its exact name
/// (`full/fillout.png`, `fillout.svg`); a file of that name in the hwt-icons
/// folder (one Harry put there); a bundled cut-out by its stem, as the
/// `-mark` entries name them (`fillout.png` draws `fillout.svg`). A file is
/// drawn only if it's a regular one of MAX_PICTURE or less.
fn find_picture(root: Option<&Path>, name: &str) -> Option<PathBuf> {
    let path = Path::new(name);
    if path.is_absolute() {
        return small_file(path).then(|| path.to_path_buf());
    }
    let root = root?;
    let bundled = |name: &str| {
        BUNDLED
            .iter()
            .any(|(b, _)| *b == name)
            .then(|| root.join(BUNDLED_DIR).join(name))
            .filter(|p| p.is_file())
    };
    bundled(name).or_else(|| own_file(root, name)).or_else(|| {
        let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
        // The cut-outs sit at the top; the full icons under full/ go by name.
        if stem.contains('/') {
            None
        } else {
            bundled(&format!("{stem}.svg"))
        }
    })
}

/// A file of exactly this name in the hwt-icons folder, which doesn't lead
/// out of it by `..` or a link.
fn own_file(root: &Path, name: &str) -> Option<PathBuf> {
    let rel = Path::new(name);
    if name.is_empty() || !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let root = std::fs::canonicalize(root).ok()?;
    let path = std::fs::canonicalize(root.join(rel)).ok()?;
    (path.starts_with(&root) && small_file(&path)).then_some(path)
}

fn small_file(path: &Path) -> bool {
    threadbear_core::open_policy::local_metadata(path)
        .is_ok_and(|m| m.is_file() && m.len() <= MAX_PICTURE)
}

#[derive(Debug, PartialEq)]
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
fn task_key(t: &ThreadSummary) -> Option<&str> {
    let icon = t.started_by.as_ref()?.get("icon")?.as_str()?;
    icon.strip_prefix("hwt:").filter(|k| !k.is_empty())
}

/// The key of the longest folder that holds `cwd`.
fn folder_key<'a>(s: &'a Settings, cwd: &str) -> Option<&'a str> {
    s.folders
        .iter()
        .find(|(p, _)| {
            cwd.strip_prefix(p.trim_end_matches('/'))
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        })
        .map(|(_, k)| k.as_str())
}

/// What a thread's tile shows, if not the normal one: its task icon (task
/// mode), else its folder's icon (falling back to the folder fallback when the
/// folder names a key the library doesn't have). Threads with neither (Harry's
/// own conversations) keep Threadbear's normal tile.
pub(crate) fn resolve(t: &ThreadSummary) -> Option<Look> {
    resolve_in(&current(), task_key(t), &t.cwd, look_of)
}

/// The library key of the icon a thread's tile draws in place of the normal
/// one (its task's, else its folder's), None for the normal tile: a sidebar
/// row's `taskIcon` in the automation dump (features/hwt-folders-icons.feature).
#[cfg(feature = "automation")]
pub(crate) fn drawn_key(t: &ThreadSummary) -> Option<String> {
    resolve_with_key(&current(), task_key(t), &t.cwd, look_of).map(|(key, _)| key)
}

fn resolve_in(
    s: &Settings,
    task: Option<&str>,
    cwd: &str,
    look: impl Fn(&Entry) -> Option<Look>,
) -> Option<Look> {
    resolve_with_key(s, task, cwd, look).map(|(_, l)| l)
}

/// What resolve_in draws, with the library key it came from.
fn resolve_with_key(
    s: &Settings,
    task: Option<&str>,
    cwd: &str,
    look: impl Fn(&Entry) -> Option<Look>,
) -> Option<(String, Look)> {
    if s.mode == "task" {
        if let Some((key, l)) = task.and_then(|k| s.entry(k).and_then(&look).map(|l| (k, l))) {
            return Some((key.to_string(), l));
        }
    }
    let key = folder_key(s, cwd)?;
    // The folder's own key, or the fallback only when the library hasn't got it.
    let (key, entry) = match s.entry(key) {
        Some(e) => (key, e),
        None => (s.folder_fallback.as_str(), s.entry(&s.folder_fallback)?),
    };
    look(entry).map(|l| (key.to_string(), l))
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
        Look::Picture(path) => img(crate::fit_picture::icon_source(&path, Some(side * 0.62)))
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

#[cfg(test)]
mod tests {
    // By name: `super::*` would bring in GPUI's own `test` attribute (from
    // `gpui_kit::*`) in place of the standard one.
    use super::{
        find_picture, folder_key, parse, resolve_in, resolve_with_key, task_key, write_bundled,
        Entry, Look, BUNDLED, BUNDLED_DIR, MAX_PICTURE,
    };
    use serde_json::{json, Value};
    use std::path::{Path, PathBuf};
    use threadbear_core::inbox::ThreadSummary;
    use threadbear_core::private_file;

    fn shared() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../shared/hwt-icons")
    }

    fn thread(cwd: &str, icon: Option<&str>) -> ThreadSummary {
        ThreadSummary {
            cwd: cwd.to_string(),
            started_by: icon.map(|i| json!({ "kind": "tool", "label": "T", "icon": i })),
            ..Default::default()
        }
    }

    /// Which entry a tile drew, by its title.
    fn titled(e: &Entry) -> Option<Look> {
        Some(Look::Symbol(e.title.clone()))
    }

    #[test]
    fn the_built_in_copy_parses_with_both_worker_folders_and_no_fallback() {
        let s = parse(&Value::Null, false);
        assert!(!s.from_runner);
        assert_eq!(s.mode, "task");
        assert_eq!(s.folder_fallback, "");
        for dir in [
            "/home/harry/event-inbox-worker-magpie",
            "/home/harry/event-inbox-worker",
        ] {
            assert_eq!(folder_key(&s, dir), Some("event-inbox"), "{dir}");
        }
        assert_eq!(s.library.len(), 32);
        let fillout = s.entry("fillout").unwrap();
        assert_eq!(fillout.picture.as_deref(), Some("full/fillout.png"));
        let mark = s.entry("zite-mark").unwrap();
        assert_eq!(mark.picture, None);
        assert_eq!(mark.symbol.as_deref(), Some("square.stack.3d.up"));
    }

    #[test]
    fn parse_fills_what_is_left_out_and_sorts_folders_longest_first() {
        let s = parse(
            &json!({
                "folders": { "/a": "x", "/a/b/c": "z", "/a/b": "y", "/n": 3 },
                "library": { "k": { "title": "", "picture": "", "symbol": "star" } }
            }),
            true,
        );
        assert!(s.from_runner);
        assert_eq!(s.mode, "task");
        assert_eq!(s.folder_fallback, "");
        let order: Vec<&str> = s.folders.iter().map(|(p, _)| p.as_str()).collect();
        assert_eq!(order, ["/a/b/c", "/a/b", "/a"]);
        let k = s.entry("k").unwrap();
        assert_eq!(k.title, "k");
        assert_eq!(k.picture, None);
        assert_eq!(k.symbol.as_deref(), Some("star"));
        // Not an object: the built-in copy.
        assert_eq!(parse(&json!("nope"), true).library.len(), 32);
    }

    #[test]
    fn folder_key_takes_the_longest_folder_and_only_whole_names() {
        let s = parse(&json!({ "folders": { "/a": "x", "/a/b/": "y" } }), true);
        assert_eq!(folder_key(&s, "/a/b/c"), Some("y"));
        assert_eq!(folder_key(&s, "/a/b"), Some("y"));
        assert_eq!(folder_key(&s, "/a/bc"), Some("x"));
        assert_eq!(folder_key(&s, "/a"), Some("x"));
        assert_eq!(folder_key(&s, "/ab"), None);
    }

    #[test]
    fn resolve_takes_the_task_then_the_folder_then_the_fallback() {
        let s = parse(
            &json!({
                "mode": "task",
                "folderFallback": "folder",
                "folders": { "/w": "inbox", "/w/deep": "missing" },
                "library": {
                    "make": { "title": "Make", "symbol": "gear" },
                    "inbox": { "title": "Inbox", "symbol": "tray" },
                    "folder": { "title": "Folder", "symbol": "folder" },
                    "blank": { "title": "Blank", "symbol": "nothing" }
                }
            }),
            true,
        );
        let look = |e: &Entry| (e.title != "Blank").then(|| Look::Symbol(e.title.clone()));
        let drew = |task: Option<&str>, cwd: &str| match resolve_in(&s, task, cwd, look) {
            Some(Look::Symbol(t)) => Some(t),
            _ => None,
        };
        assert_eq!(drew(Some("make"), "/w").as_deref(), Some("Make"));
        assert_eq!(drew(Some("make"), "/elsewhere").as_deref(), Some("Make"));
        // A key the library doesn't have, or one with nothing to draw: the folder's.
        assert_eq!(drew(Some("nope"), "/w/x").as_deref(), Some("Inbox"));
        assert_eq!(drew(Some("blank"), "/w").as_deref(), Some("Inbox"));
        // The fallback only stands in for a matched folder's missing key.
        assert_eq!(drew(None, "/w/deep/x").as_deref(), Some("Folder"));
        assert_eq!(drew(None, "/elsewhere"), None);
        // Folder mode leaves task keys out.
        let folder_mode = parse(
            &json!({ "mode": "folder", "folders": s.raw["folders"], "library": s.raw["library"] }),
            true,
        );
        assert_eq!(
            resolve_in(&folder_mode, Some("make"), "/w", titled),
            Some(Look::Symbol("Inbox".into()))
        );
        // With no fallback a matched folder's missing key keeps the normal tile.
        let no_fallback = parse(
            &json!({ "folders": { "/w": "missing" }, "library": s.raw["library"] }),
            true,
        );
        assert_eq!(resolve_in(&no_fallback, None, "/w", titled), None);
        // The key comes off the thread's startedBy.icon.
        assert_eq!(task_key(&thread("/w", Some("hwt:make"))), Some("make"));
        assert_eq!(task_key(&thread("/w", Some("hwt:"))), None);
        assert_eq!(task_key(&thread("/w", Some("wrench"))), None);
        assert_eq!(task_key(&thread("/w", None)), None);
    }

    #[test]
    fn the_key_drawn_is_the_one_its_look_came_from() {
        let s = parse(
            &json!({
                "folderFallback": "folder",
                "folders": { "/w": "inbox", "/w/deep": "missing" },
                "library": {
                    "make": { "title": "Make", "symbol": "gear" },
                    "inbox": { "title": "Inbox", "symbol": "tray" },
                    "folder": { "title": "Folder", "symbol": "folder" }
                }
            }),
            true,
        );
        let key =
            |task: Option<&str>, cwd: &str| resolve_with_key(&s, task, cwd, titled).map(|(k, _)| k);
        assert_eq!(key(Some("make"), "/w").as_deref(), Some("make"));
        assert_eq!(key(Some("nope"), "/w").as_deref(), Some("inbox"));
        assert_eq!(key(None, "/w/deep/x").as_deref(), Some("folder"));
        assert_eq!(key(None, "/elsewhere"), None);
        // The same look resolve_in draws.
        for (task, cwd) in [
            (Some("make"), "/w"),
            (None, "/w/deep/x"),
            (None, "/elsewhere"),
        ] {
            assert_eq!(
                resolve_with_key(&s, task, cwd, titled).map(|(_, l)| l),
                resolve_in(&s, task, cwd, titled)
            );
        }
    }

    #[test]
    fn every_picture_in_shared_is_bundled_and_every_built_in_one_is_found() {
        let mut files = Vec::new();
        for (dir, prefix) in [(shared(), ""), (shared().join("full"), "full/")] {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.ends_with(".svg") || name.ends_with(".png") {
                    files.push(format!("{prefix}{name}"));
                }
            }
        }
        files.sort();
        let mut bundled: Vec<String> = BUNDLED.iter().map(|(n, _)| n.to_string()).collect();
        bundled.sort();
        assert_eq!(bundled, files);

        let root = tempfile::tempdir().unwrap();
        write_bundled(root.path());
        let s = parse(&Value::Null, false);
        for (key, e) in &s.library {
            let Some(picture) = e.picture.as_deref() else {
                continue;
            };
            let found = find_picture(Some(root.path()), picture);
            assert!(
                found.is_some_and(|p| p.starts_with(root.path().join(BUNDLED_DIR))),
                "{key}: {picture}"
            );
        }
    }

    #[test]
    fn bundled_pictures_go_in_their_own_folder_and_are_rewritten_when_they_differ() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let mine = root.join("full/fillout.png");
        private_file::write(&mine, b"Harry's own").unwrap();
        let stale = root.join(BUNDLED_DIR).join("full/make.png");
        private_file::write(&stale, b"an older app's").unwrap();
        write_bundled(root);
        assert_eq!(std::fs::read(&mine).unwrap(), b"Harry's own");
        for (name, bytes) in BUNDLED {
            assert_eq!(
                std::fs::read(root.join(BUNDLED_DIR).join(name)).unwrap(),
                *bytes
            );
        }
        let top: Vec<String> = std::fs::read_dir(root)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(top.len(), 2, "{top:?}");
    }

    #[test]
    fn find_picture_goes_absolute_bundled_own_then_cut_out_by_stem() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("hwt-icons");
        let at = |rel: &str| std::fs::canonicalize(root.join(rel)).unwrap();
        let find = |name: &str| find_picture(Some(root.as_path()), name);
        private_file::dir(&root).unwrap();
        // Nothing bundled written yet: the bundled names aren't found.
        assert_eq!(find("full/fillout.png"), None);
        write_bundled(&root);
        let bundled = |name: &str| Some(root.join(BUNDLED_DIR).join(name));

        // An absolute path, as it is.
        let outside = dir.path().join("elsewhere.png");
        private_file::write(&outside, b"png").unwrap();
        assert_eq!(find(outside.to_str().unwrap()), Some(outside.clone()));
        assert_eq!(
            find_picture(None, outside.to_str().unwrap()),
            Some(outside.clone())
        );
        assert_eq!(find(dir.path().join("gone.png").to_str().unwrap()), None);

        // A bundled name, even with Harry's own file of that name beside it.
        private_file::write(&root.join("full/fillout.png"), b"own").unwrap();
        private_file::write(&root.join("fillout.svg"), b"own").unwrap();
        assert_eq!(find("full/fillout.png"), bundled("full/fillout.png"));
        assert_eq!(find("fillout.svg"), bundled("fillout.svg"));

        // Harry's own file, by its exact name, before a cut-out by its stem.
        private_file::write(&root.join("mine.png"), b"own").unwrap();
        private_file::write(&root.join("full/zite.png"), b"own").unwrap();
        assert_eq!(find("mine.png"), Some(at("mine.png")));
        assert_eq!(find("full/zite.png"), Some(at("full/zite.png")));
        assert_eq!(find("make.png"), bundled("make.svg"));
        private_file::write(&root.join("make.png"), b"own").unwrap();
        assert_eq!(find("make.png"), Some(at("make.png")));

        // A cut-out by its stem: the -mark entries' names.
        assert_eq!(find("fillout.png"), bundled("fillout.svg"));
        assert_eq!(find("googlecalendar.png"), bundled("googlecalendar.svg"));
        assert_eq!(find("zite.png"), None, "zite has no cut-out");
        assert_eq!(
            find("full/missive.svg"),
            None,
            "only a cut-out goes by stem"
        );
        assert_eq!(find("nothing.png"), None);
        assert_eq!(find(""), None);
    }

    #[test]
    fn find_picture_takes_only_small_regular_files_inside_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("hwt-icons");
        let find = |name: &str| find_picture(Some(root.as_path()), name);
        private_file::dir(&root).unwrap();

        // Too big, by path or by name.
        let big = vec![0u8; (MAX_PICTURE + 1) as usize];
        private_file::write(&root.join("big.png"), &big).unwrap();
        assert_eq!(find("big.png"), None);
        assert_eq!(find(root.join("big.png").to_str().unwrap()), None);
        let just = vec![0u8; MAX_PICTURE as usize];
        private_file::write(&root.join("just.png"), &just).unwrap();
        assert!(find("just.png").is_some());

        // Not a regular file: a folder, or a device.
        private_file::dir(&root.join("folder.png")).unwrap();
        assert_eq!(find("folder.png"), None);
        assert_eq!(find(root.join("folder.png").to_str().unwrap()), None);
        #[cfg(unix)]
        assert_eq!(find("/dev/zero"), None);

        // Out of the folder, by `..` or by a link.
        let outside = dir.path().join("outside.png");
        private_file::write(&outside, b"png").unwrap();
        assert_eq!(find("../outside.png"), None);
        assert_eq!(find("full/../../outside.png"), None);
        assert_eq!(find("./outside.png"), None);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("link.png")).unwrap();
            assert_eq!(find("link.png"), None);
            std::os::unix::fs::symlink(root.join("just.png"), root.join("inside.png")).unwrap();
            assert!(
                find("inside.png").is_some(),
                "a link that stays inside is fine"
            );
        }
    }
}
