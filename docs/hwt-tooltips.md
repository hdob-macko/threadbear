# hwt: tooltips go when the pointer leaves the window (Harry's fork, 19 Dec 2026)

Not upstream. On the Mac a tooltip could stay on screen after the pointer had
left the window: the dock divider's "Drag to resize" over the top-left of a
thread, say. When the pointer leaves, macOS sends GPUI an exit and no move,
and GPUI keeps the pointer's last position (`Window::dispatch_event` sets none
on `MouseExited`). A tooltip checks whether it's still hovered against that
position, so one that was up, or waiting to come up, with the pointer over
its element as it left stayed until the pointer came back. Hover styles clear
on the exit already; tooltips had no handler for it. On Windows, Mike's
`dispatch_pointer_left` (`desktop/vendor/gpui-pre-windows/src/events.rs`)
follows the exit with a move off the window, which hides them there.

The fork clears a tooltip, shown or waiting to show, on `MouseExited`
(not a touch's long-press one).

- Code: one `// hwt` block in `register_tooltip_mouse_handlers`,
  `desktop/vendor/gpui-pre/src/elements/div.rs`.
- Tests: `desktop/dock/tests/hwt_tooltips.rs`, through a headless window
  (gpui-pre's own tests don't build in this workspace): `cargo test -p
  threadbear-dock --features automation --test hwt_tooltips` in `desktop/`.
  One tooltip is up as the pointer leaves, one is waiting to come up; both
  fail without the block.
- A release that replaces `vendor/gpui-pre` drops it: carry the block over, or
  leave it out if the new GPUI hides tooltips on exit itself.
