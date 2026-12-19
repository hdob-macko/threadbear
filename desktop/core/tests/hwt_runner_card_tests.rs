// hwt (Harry's fork): which of the runner's own messages read as a card,
// left-aligned with their words as markdown, rather than upstream's centred
// note (desktop/core/src/hwt_runner_card.rs).

mod support;

use serde_json::{json, Value};
use support::*;
use threadbear_core::hwt_runner_card::{reads_as_card, NOTE_MAX_CHARS};
use threadbear_core::reducer::*;

/// The opening message of an "Ideas for <login>'s spare week" thread, as
/// runner/src/spare-week.ts `brief` writes it: paragraphs and a numbered
/// list, which the centred note ran centred line by line (19 Dec 2026).
const SPARE_WEEK: &str = "alex@example.com's week is about to go partly unused (Threadbear's check, as \"Tell me when a week's about to go unused\" is on in Settings). Suggest worthwhile work to spend it on.

The login: alex (claude, in pool Personal).
Its weekly limit is 61% used and resets in 2 days.

What to do:
1. Confirm the numbers with list_accounts.
2. Find candidate jobs that fit this login.
3. Pick the best 2 to 4.
4. Ask, don't start.
5. When I answer, start each job I picked with create_thread.";

/// The message a `user.message` event with these fields makes.
fn message(fields: Value) -> UserMessage {
    let model = from_events(vec![event(1, "user.message", fields)]);
    let RowContent::User(message) = &model.items()[0].content else {
        panic!("a user row")
    };
    message.clone()
}

fn from_runner(text: &str) -> UserMessage {
    message(json!({
        "text": text,
        "images": [],
        "origin": "runner",
        "wakeReason": "Its weekly allowance is about to reset"
    }))
}

#[test]
fn a_runner_brief_with_paragraphs_and_a_list_reads_as_a_card() {
    let brief = from_runner(SPARE_WEEK);
    assert!(reads_as_card(&brief));
    // Still the runner's own message to everything else that asks, and its
    // card keeps the line saying why it was sent.
    assert!(brief.is_from_runner());
    assert!(brief.shows_as_note());
    assert_eq!(
        brief.runner_header(),
        "Sent by the runner: its weekly allowance is about to reset"
    );
}

#[test]
fn a_short_runner_line_stays_the_centred_note() {
    assert!(!reads_as_card(&from_runner("Carry on.")));
    // Blank lines round it are trimmed, as the note trims them.
    assert!(!reads_as_card(&from_runner(
        "\n  Carry on where you left off.  \n\n"
    )));
    assert!(!reads_as_card(&from_runner(&"x".repeat(NOTE_MAX_CHARS))));
}

#[test]
fn a_runner_line_running_past_a_line_reads_as_a_card() {
    assert!(reads_as_card(&from_runner(&"x".repeat(NOTE_MAX_CHARS + 1))));
    // Characters, not bytes: as many accented letters are still one line.
    assert!(!reads_as_card(&from_runner(&"é".repeat(NOTE_MAX_CHARS))));
}

#[test]
fn only_the_runners_own_messages_change() {
    // Mike's bubble, a schedule's card and an unknown sender stay as they were.
    let mike = message(json!({"text": SPARE_WEEK, "images": []}));
    assert!(!reads_as_card(&mike));
    let schedule = message(json!({"text": SPARE_WEEK, "images": [], "origin": "schedule"}));
    assert!(!reads_as_card(&schedule));
    let unknown = message(json!({"text": SPARE_WEEK, "images": [], "origin": "somethingNew"}));
    assert!(!reads_as_card(&unknown));
}
