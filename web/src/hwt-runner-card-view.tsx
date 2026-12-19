// hwt (Harry's fork): the runner's own message of more than a line as a
// left-aligned card, shaped as a schedule's message is (`.msg-card`), where
// upstream draws a centred note with its words as markdown: a brief ran
// centred line by line, its single line breaks run together (Harry, 19 Dec
// 2026). Which messages: hwt-runner-card.ts.
//
// The words are drawn as they were sent, line breaks kept and web addresses
// links as written (draft.ts `bareLinks`, through link-confirm.tsx), not as
// markdown: a runner message can carry an email's words, and markdown would
// hide some of them (an HTML comment) or show one address for a link to
// another. As the Mac's card does (desktop/gpui/src/rows/hwt_runner_card.rs).
import { Fragment, type ReactNode } from 'react';
import { bareLinks } from './draft';
import { OutLink } from './link-confirm';

export function RunnerCard({ id, seq, text, children }: { id?: string; seq: number; text: string; children?: ReactNode }) {
  return (
    <div id={id} className="msg msg-card" data-seq={seq}>
      <div className="msg-card-head">From Threadbear</div>
      <div className="hwt-runner-card-body">
        {bareLinks(text.trim()).map((span, i) =>
          span.link ? (
            <OutLink key={i} href={span.link}>
              {span.text}
            </OutLink>
          ) : (
            <Fragment key={i}>{span.text}</Fragment>
          ),
        )}
      </div>
      {children}
    </div>
  );
}
