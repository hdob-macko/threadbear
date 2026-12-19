# hwt: the runner's long messages as a card (Harry's fork, 19 Dec 2026)

Not upstream. Upstream's desktop app draws every message the runner sends by
itself (`origin: "runner"`) as a quiet centred note: the "Sent by the runner:
..." line, then the words as one centred block of plain text
(`runner_note_row` in `desktop/gpui/src/rows.rs`). A brief came out centred
line by line, its numbered list centred and its paragraphs run together: the
first message of an "Ideas for <login>'s spare week" thread, and as much a
coordinator's hand-off, an email passed on or the carry-on after a restart.

In the fork, a runner message with a line break of its own, or longer than
about one line (`NOTE_MAX_CHARS`, 120 characters), is drawn as a card shaped
like a schedule's message (`message_card`): on the left, the "Sent by the
runner" line on top with a server icon, and the words under it as they were
sent, left-aligned with every line break kept, selectable, web addresses
clickable as written (as Mike's bubble draws his). A short one stays the
centred note. Mike's messages, schedules, other threads' agents and review
notes are drawn as before.

Not markdown, on purpose. A runner message can carry words from outside (an
email or Slack message passed on, `emailBlock` in `runner/src/mail-watch.ts`),
and markdown would hide some of them from Harry while the agent still reads
them (an HTML comment), show one address for a link to another, offer a shell
block to the Terminal, and run the runner's single line breaks together into
one paragraph. Find in thread reads a runner message as plain text
(`desktop/core/src/thread_find.rs`), which matches what the card shows.

The website does the same with the same rule, outside a "Worked" fold (inside
one the note is on the left already): a `.msg-card` headed "From Threadbear",
its words as sent with bare web addresses as links (`bareLinks`, opened
through `link-confirm.tsx`).

- Code, desktop: `desktop/core/src/hwt_runner_card.rs` (which messages),
  `desktop/gpui/src/rows/hwt_runner_card.rs` (the card); `// hwt:` lines in
  `desktop/core/src/lib.rs` and `desktop/gpui/src/rows.rs` (the `mod` line
  and the hook before `runner_note_row` in `user_row`).
- Code, website: `web/src/hwt-runner-card.ts` (which messages) and
  `hwt-runner-card-view.tsx` (the card); `// hwt` lines in
  `web/src/transcript-rows.tsx` (two imports, the hook in the runner note's
  branch) and one rule in `web/src/styles.css`.
- Tests: `desktop/core/tests/hwt_runner_card_tests.rs`,
  `web/src/hwt-runner-card.test.ts`.
- The phone draws runner messages its own way, unchanged.
- Take it out: delete the files, the tests and the `hwt` lines.
