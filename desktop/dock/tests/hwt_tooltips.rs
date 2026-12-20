// hwt (Harry's fork): a tooltip goes when the pointer leaves the window. The
// Mac says that with an exit and no move, and GPUI keeps the pointer's last
// position, so a tooltip up, or waiting to come up, over its element stayed
// on screen: the dock divider's "Drag to resize" over a thread. The fix is the
// `// hwt` block in desktop/vendor/gpui-pre/src/elements/div.rs
// (docs/hwt-tooltips.md), tried here through a headless window, as gpui-pre's
// own tests don't build in this workspace. Run with
// `cargo test -p threadbear-dock --features automation --test hwt_tooltips`.
#![cfg(feature = "automation")]

use gpui_kit::test::{TestEventExt as _, TestWindowExt as _};
// Named, not `gpui_kit::*`, as in press.rs: a glob shadows the built-in #[test].
use gpui_kit::{
    div, point, px, AnyWindowHandle, AppContext as _, Context, InputEvent as _,
    InteractiveElement as _, IntoElement, MouseExitEvent, ParentElement as _, Render,
    StatefulInteractiveElement as _, Styled as _, TestAppContext, Window,
};
use std::{cell::Cell, rc::Rc, time::Duration};

/// Longer than GPUI waits before a tooltip comes up (half a second).
const PAST_THE_DELAY: Duration = Duration::from_millis(600);

/// The tooltip, counting the frames it's drawn in.
struct Tip(Rc<Cell<usize>>);

impl Render for Tip {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.0.set(self.0.get() + 1);
        div().w(px(40.)).h(px(20.))
    }
}

/// A window with one element in its top-left corner, with a tooltip.
struct Target(Rc<Cell<usize>>);

impl Render for Target {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let drawn = self.0.clone();
        div().size_full().child(
            div()
                .id("target")
                .w(px(50.))
                .h(px(50.))
                .tooltip(move |_, cx| cx.new(|_| Tip(drawn.clone())).into()),
        )
    }
}

/// The window, and the count of frames its tooltip was drawn in.
fn open(cx: &mut TestAppContext) -> (AnyWindowHandle, Rc<Cell<usize>>) {
    let drawn = Rc::new(Cell::new(0));
    let window = cx.add_window({
        let drawn = drawn.clone();
        move |_, _| Target(drawn)
    });
    (window.into(), drawn)
}

/// The pointer comes onto the element.
fn pointer_onto_target(cx: &mut TestAppContext, window: AnyWindowHandle) {
    cx.update_window(window, |_, w, cx| {
        w.pointer_move(point(px(10.), px(10.)), None, cx)
    })
    .unwrap();
}

/// The pointer leaves the window from over the element, as the Mac says it:
/// an exit and no move.
fn pointer_leaves_window(cx: &mut TestAppContext, window: AnyWindowHandle) {
    cx.update_window(window, |_, w, cx| {
        w.dispatch_event(
            MouseExitEvent {
                position: point(px(10.), px(10.)),
                pressed_button: None,
                modifiers: Default::default(),
            }
            .to_platform_input(),
            cx,
        );
    })
    .unwrap();
}

/// Time passes, and the window draws a frame.
fn wait_and_draw(cx: &mut TestAppContext, window: AnyWindowHandle) {
    cx.executor().advance_clock(PAST_THE_DELAY);
    cx.run_until_parked();
    cx.update_window(window, |_, w, cx| w.render_frame(cx))
        .unwrap();
}

#[gpui_kit::test]
async fn a_tooltip_goes_when_the_pointer_leaves_the_window(cx: &mut TestAppContext) {
    let (window, drawn) = open(cx);
    pointer_onto_target(cx, window);
    wait_and_draw(cx, window);
    assert!(drawn.get() > 0, "the tooltip never came up");

    pointer_leaves_window(cx, window);
    let before = drawn.get();
    wait_and_draw(cx, window);
    wait_and_draw(cx, window);
    assert_eq!(drawn.get(), before, "the tooltip stayed on screen");
}

#[gpui_kit::test]
async fn a_tooltip_waiting_to_come_up_stays_away_once_the_pointer_left(cx: &mut TestAppContext) {
    let (window, drawn) = open(cx);
    pointer_onto_target(cx, window);
    pointer_leaves_window(cx, window);
    wait_and_draw(cx, window);
    wait_and_draw(cx, window);
    assert_eq!(drawn.get(), 0, "the tooltip came up after the pointer left");
}
