// hwt (Harry's fork): which of the runner's own messages read as a card.
//
// Upstream draws every message the runner sends by itself as a quiet centred
// note (gpui rows.rs `runner_note_row`): its "Sent by the runner" line, then
// the words as one centred block of plain text. That suits a short line, but
// a brief ran centred line by line, its numbered list centred and its
// paragraphs run together: the opening message of an "Ideas for <login>'s
// spare week" thread (Harry, 19 Dec 2026), and as much a coordinator's
// hand-off, an email passed on or the carry-on after a restart. Those read as
// a card instead, shaped as a schedule's message is: on the left, the "Sent
// by the runner" line on top and the words under it as they were sent, line
// breaks kept, never as markdown, as they can carry an email's words
// (desktop/gpui/src/rows/hwt_runner_card.rs). A short one stays the note.
use crate::reducer::UserMessage;

/// The most characters the runner's message has and still shows as the
/// centred note: about one line of the reading column at the note's size
/// (13 pt across 780 pt). Past it, the note wraps into centred lines.
pub const NOTE_MAX_CHARS: usize = 120;

/// The runner's own message reads as a card: it has a line break of its own
/// (paragraphs, a list, a code block) or runs past a line. Anyone else's
/// message, a schedule's included, is drawn as it was.
pub fn reads_as_card(message: &UserMessage) -> bool {
    if !message.is_from_runner() {
        return false;
    }
    let body = message.text.trim();
    body.contains('\n') || body.chars().count() > NOTE_MAX_CHARS
}
