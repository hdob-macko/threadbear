// hwt (Harry's fork): which of the runner's own messages the website draws
// as a left-aligned card (hwt-runner-card-view.tsx) rather than upstream's
// centred note, as the Mac does (desktop/core/src/hwt_runner_card.rs,
// docs/hwt-runner-card.md). The same rule on both, so a message looks the
// same wherever it's read.

/** About one line of the reading column; desktop's `NOTE_MAX_CHARS`. */
export const NOTE_MAX_CHARS = 120;

/**
 * The runner's own message reads as a card: it has a line break of its own
 * (paragraphs, a list) or runs past a line. Takes the message's text.
 */
export function readsAsCard(text: string): boolean {
  const body = text.trim();
  return body.includes('\n') || [...body].length > NOTE_MAX_CHARS;
}
