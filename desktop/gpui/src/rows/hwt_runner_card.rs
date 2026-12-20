// hwt (Harry's fork): the runner's own message of more than a line as a card,
// shaped as a schedule's message is (rows.rs `message_card`): on the left,
// the "Sent by the runner" line on top and its words under it, so a brief's
// paragraphs and numbered list read as they were written. Upstream's centred
// note (`runner_note_row`) ran them centred line by line (Harry, 19 Dec
// 2026). Which messages: threadbear_core::hwt_runner_card.
//
// The words are drawn as they were sent, as Mike's bubble draws his, not as
// markdown: a runner message can carry an email or other words from outside,
// and markdown would hide some of them (an HTML comment), dress a link up as
// another address or offer a shell block to the Terminal, and join the
// runner's single line breaks into one paragraph. As written, the card shows
// everything the agent was told, and find in thread (thread_find.rs, which
// reads a runner message as plain text) finds what the card shows.
use super::metrics::{user_bottom, user_top, BUBBLE_RADIUS, CARD_PAD};
use crate::style::{self, size, MAX_CONTENT_WIDTH, SIDE_INSET};
use crate::thread::ThreadPane;
use gpui_kit::component::{h_flex, v_flex};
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
        // Selectable, its web addresses links as written (`bubble_words`).
        let words = self.bubble_words(
            ("runner-text", ix),
            message.text.trim().to_owned(),
            &row.id,
            cx,
        );
        let card = v_flex()
            .p(px(CARD_PAD))
            .rounded(px(BUBBLE_RADIUS))
            .bg(style::card_background(cx))
            .border_1()
            .border_color(style::card_border(cx))
            .child(div().mb(px(8.)).child(title))
            .child(
                div()
                    .w_full()
                    .text_size(px(size::BODY))
                    .line_height(px(size::BODY_LINE))
                    .text_color(style::label_text(cx))
                    .child(words),
            );
        Some(
            h_flex()
                .w_full()
                .px(px(SIDE_INSET))
                .justify_center()
                .child(
                    div()
                        .w_full()
                        .max_w(px(MAX_CONTENT_WIDTH))
                        .pt(px(user_top()))
                        .pb(px(user_bottom()))
                        .child(card),
                )
                .into_any_element(),
        )
    }
}
