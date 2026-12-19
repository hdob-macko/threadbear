// hwt (Harry's fork): the runner's own message of more than a line as a card,
// as a schedule's message is (rows.rs `message_card`): on the left, the
// "Sent by the runner" line on top and its words as markdown under it, so a
// brief's paragraphs, numbered list and code read as they were written.
// Upstream's centred note (`runner_note_row`) ran them centred line by line
// (Harry, 19 Dec 2026). Which messages: threadbear_core::hwt_runner_card.
use crate::style::{self, size};
use crate::thread::ThreadPane;
use gpui_kit::component::h_flex;
use gpui_kit::prelude::*;
use gpui_kit::*;
// The zoom-aware px (style.rs), in place of GPUI's.
use crate::style::px;
use threadbear_core::reducer::{Row, UserMessage};

/// The header line's height, as a schedule card's.
const HEADER_LINE: f32 = 17.;

impl ThreadPane {
    /// The runner's message as a card, when it reads as one; None leaves it
    /// to the centred note.
    pub(super) fn hwt_runner_card(
        &mut self,
        ix: usize,
        row: &Row,
        message: &UserMessage,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        if !threadbear_core::hwt_runner_card::reads_as_card(message) {
            return None;
        }
        let faint = style::faint_text(cx);
        // Why it was sent wraps rather than being cut off, as the note's did.
        let title = h_flex()
            .min_h(px(HEADER_LINE))
            .items_start()
            .text_size(px(size::SMALL))
            .line_height(px(HEADER_LINE))
            .text_color(faint)
            .child(
                div()
                    .flex_none()
                    .h(px(HEADER_LINE))
                    .mr(px(3.))
                    .flex()
                    .items_center()
                    .child(
                        crate::icons::symbol("server.rack")
                            .size(px(size::SMALL))
                            .text_color(faint),
                    ),
            )
            .child(div().flex_1().min_w_0().child(message.runner_header()))
            .into_any_element();
        Some(self.message_card(ix, row, title, &message.text, cx))
    }
}
