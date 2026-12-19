# hwt: the runner's long messages as a card (Harry's fork, 19 Dec 2026)

Not upstream. Upstream's desktop app draws every message the runner sends by
itself (`origin: "runner"`) as a quiet centred note: the "Sent by the runner:
..." line, then the words as one centred block of plain text
(`runner_note_row` in `desktop/gpui/src/rows.rs`). A brief came out centred
line by line, its numbered list centred and its paragraphs run together: the
first message of an "Ideas for <login>'s spare week" thread, and as much a
coordinator's hand-off, an email passed on or the carry-on after a restart.

In the fork, a runner message with a line break of its own, or longer than
about one line (`NOTE_MAX_CHARS`, 120 characters), is drawn as the card a
schedule's message uses (`message_card`): on the left, the "Sent by the
runner" line on top with a server icon, and the words as markdown under it
(paragraphs, lists, code, links, selectable). A short one stays the centred
note. Mike's messages, schedules, other threads' agents and review notes are
drawn as before.

- Code: `desktop/core/src/hwt_runner_card.rs` (which messages),
  `desktop/gpui/src/rows/hwt_runner_card.rs` (the card); `// hwt:` lines in
  `desktop/core/src/lib.rs` and `desktop/gpui/src/rows.rs` (the `mod` line
  and the hook before `runner_note_row` in `user_row`).
- Tests: `desktop/core/tests/hwt_runner_card_tests.rs`.
- Desktop only. The website centres the runner's note too, with its words as
  markdown (`.runner-note` in `web/src/styles.css`); the phone draws its own.
- Take it out: delete the two files, the test and the `// hwt:` lines.
