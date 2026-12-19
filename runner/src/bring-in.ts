// Starting a thread that brings Mike's releases into someone's fork
// (docs/setup-and-updates.md section 2.3, "Bringing them in by itself").
//
// Mike, 6 Nov 2026: rather than a banner or a nag, a fork's runner starts a
// thread every so often (every 5 days unless runner.json's
// `releases.bringIn` says otherwise) when there's a release main doesn't
// have. The thread does the merge in its own worktree and runs the checks
// (docs/bringing-in-updates.md), so it reaches the inbox with one question:
// land it? Asking before landing stays the rule.
//
// What keeps it from being annoying:
// - only when a release is waiting, so a quiet week starts nothing;
// - one thread for all of them (Harry, 19 Dec 2026): "Mike's updates" is
//   started once, and every later release goes to it as a message on top
//   of the last, on the same timer, even after it was archived (it comes
//   back to the inbox). Work a release needs room for (a clash, a failed
//   check) goes in side threads it starts, which nest under it. Only a
//   deleted one is replaced by a new thread;
// - a release with a commit Mike marked `Important:` doesn't wait for the
//   timer (unless it's off).
//
// The timer starts the first time this runs, so turning it on (or bringing
// in the release that has it) doesn't start a thread straight away.
import fs from 'node:fs';
import path from 'node:path';
import type { Clock } from './clock.ts';
import type { Logger } from './log.ts';
import type { UpstreamRelease, UpstreamStatus } from './upstream.ts';
import { atomicWriteFileSync } from './fsutil.ts';

export const DEFAULT_BRING_IN_DAYS = 5;
const DAY_MS = 24 * 60 * 60_000;

// runner.json `releases.bringIn`: every so many days, only for important
// releases, or never.
export type BringInSetting = number | 'important' | 'off';

export function parseBringIn(v: unknown): BringInSetting | undefined {
  if (v === 'important' || v === 'off') return v;
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 365) return v;
  return undefined;
}

type State = {
  // When the clock last started: a thread started or messaged, or this
  // first ran.
  since: string;
  threadId?: string;
  // The release that thread was last asked to bring in.
  tag?: string;
  // Important commits already acted on, so each starts at most one thread.
  important?: string[];
};

export type BringInDeps = {
  home: string;
  clock: Clock;
  log: Logger;
  setting: () => BringInSetting;
  // Starts the thread; returns its id.
  start: (r: { text: string; title: string; why: string }) => string;
  // Whether a thread is still there and not archived.
  open: (threadId: string) => boolean;
  // Whether a thread is still there at all, archived or not (not deleted).
  // Left out, only an open one counts.
  exists?: (threadId: string) => boolean;
  // Brings an archived thread back to the inbox, so the release sent to it
  // is read rather than held until someone unarchives it.
  reopen?: (threadId: string) => void;
  // Queues a message to it.
  send: (threadId: string, text: string) => void;
  // A Bring Them In or Let's Discuss thread someone started themselves
  // that's still open, so the timer doesn't start a second one beside it.
  openByHand?: () => string | undefined;
};

export class BringIn {
  private readonly deps: BringInDeps;

  constructor(deps: BringInDeps) {
    this.deps = deps;
  }

  private file(): string {
    return path.join(this.deps.home, 'runner', 'bring-in.json');
  }

  private read(): State | undefined {
    try {
      const s = JSON.parse(fs.readFileSync(this.file(), 'utf8')) as State;
      return typeof s.since === 'string' ? s : undefined;
    } catch {
      return undefined;
    }
  }

  private write(s: State): void {
    atomicWriteFileSync(this.file(), JSON.stringify(s, null, 2) + '\n');
  }

  // After each release check (upstream.ts onChecked). Returns what it did,
  // for the tests and the log.
  consider(up: UpstreamStatus): 'off' | 'nothing' | 'waiting' | 'started' | 'sent' {
    const setting = this.deps.setting();
    if (setting === 'off') return 'off';
    const now = this.deps.clock.now();
    let s = this.read();
    if (!s) {
      // The first time: the timer starts now. An important release that's
      // already waiting still goes ahead below.
      s = { since: new Date(now).toISOString() };
      this.write(s);
    }
    const r = up.state === 'available' ? up.release : undefined;
    if (!r || r.changes <= 0) return 'nothing';
    const seen = new Set(s.important ?? []);
    const fresh = (r.important ?? []).filter((i) => !seen.has(i.commit));
    const due = fresh.length > 0 || (typeof setting === 'number' && now - Date.parse(s.since) >= setting * DAY_MS);
    if (!due) return 'waiting';

    const important = [...seen, ...fresh.map((i) => i.commit)];
    const exists = (id: string) => (this.deps.exists ?? this.deps.open)(id);
    if (!(s.threadId && exists(s.threadId))) {
      const byHand = this.deps.openByHand?.();
      if (byHand) s = { ...s, threadId: byHand, tag: undefined };
    }
    if (s.threadId && exists(s.threadId)) {
      // Already asked about this release: nothing new to say.
      if (s.tag === r.tag && !fresh.length) return 'waiting';
      // Archived since the last one: back to the inbox, with this one on top.
      if (!this.deps.open(s.threadId)) this.deps.reopen?.(s.threadId);
      this.deps.send(s.threadId, followUp(r, fresh));
      this.write({ since: new Date(now).toISOString(), threadId: s.threadId, tag: r.tag, important });
      this.deps.log.info('told the bring-in thread about a newer release', { threadId: s.threadId, tag: r.tag });
      return 'sent';
    }
    const threadId = this.deps.start({ text: firstMessage(r, fresh, setting), title: title(), why: fresh.length ? "an important release from Mike" : "Mike's new releases" });
    this.write({ since: new Date(now).toISOString(), threadId, tag: r.tag, important });
    this.deps.log.info('started a thread to bring in a release', { threadId, tag: r.tag, important: fresh.length });
    return 'started';
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// A release's day on this Mac, "6 Nov": from when it was tagged. The tag's
// name is the day on Mike's runner in Perth, which was "tomorrow" all
// afternoon in California (Wayne, 14 Nov 2026), so the name is only the
// fallback, for a release with no date.
export function releaseDay(tag: string, date?: string): string {
  const at = date ? new Date(date) : undefined;
  if (at && !Number.isNaN(at.getTime())) return `${at.getDate()} ${MONTHS[at.getMonth()]}`;
  const m = /(\d{4})-(\d{2})-(\d{2})$/.exec(tag);
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : tag;
}

// The one thread's title, for every release after the first too, so it
// doesn't name a day it has moved past.
export const UPDATES_TITLE = "Mike's updates";

function title(): string {
  return UPDATES_TITLE;
}

// How the thread is kept: each release on top of the last, side threads for
// work that needs room of its own.
const ONE_THREAD = `This is the one thread for Mike's updates: each new release comes here as a message on top of the last, rather than as a new thread, so keep it as the running record of what each one brought and what landed. When a release needs work with room of its own (settling a clash, fixing a check that fails, trying something out), start a side thread for it from here with create_thread (it nests under this one), and bring what it found back here before landing.`;

function importantLines(fresh: { why: string }[]): string {
  // The same words on several commits (a fix and its follow-ups) once.
  return [...new Set(fresh.map((i) => i.why))].map((w) => `- ${w}`).join('\n');
}

function changes(r: UpstreamRelease): string {
  return `${r.changes} change${r.changes === 1 ? '' : 's'}`;
}

function firstMessage(r: UpstreamRelease, fresh: { why: string }[], setting: BringInSetting): string {
  const why = fresh.length
    ? `Mike marked part of it important, so this didn't wait for the usual timer:\n${importantLines(fresh)}\n\n`
    : '';
  const how = setting === 'important'
    ? 'This runner only starts these for releases Mike marks important'
    : `This runner starts one of these every ${setting} day${setting === 1 ? '' : 's'} when there's a release waiting`;
  return `Mike's release ${r.tag} (${releaseDay(r.tag, r.date)}) has ${changes(r)} this copy doesn't have yet. ${why}Bring it in: follow docs/bringing-in-updates.md. Work out the merge of its commit ${r.commit} (the one its signature was checked for) with scripts/merge-preview.sh, without checking anything out, then tell me in a few lines what it brings and how you'd settle anything that clashes with my changes, and ask. Run nothing from it until I say go: don't check it out, install, build or run its checks or tests (no ./check.sh, no npm ci). Once I say go, merge it in this thread's worktree, run the checks and land. This thread runs on this install's default mode, so a step that mode asks about waits for my yes on a card. If it clashes in a way you can't settle, ask me which I'd rather have.

${ONE_THREAD}

${how} (runner.json \`releases.bringIn\`, or Settings › General › Updates from Mike). If I say I don't want these, change that setting for me.`;
}

function followUp(r: UpstreamRelease, fresh: { why: string }[]): string {
  const why = fresh.length ? ` Mike marked part of it important:\n${importantLines(fresh)}\n` : '';
  return `Mike has a newer release, ${r.tag} (${releaseDay(r.tag, r.date)}, ${changes(r)} this copy doesn't have).${why} It includes everything in the last one this thread was asked about, so if that one hasn't landed yet, bring in this one instead. Same way as before (docs/bringing-in-updates.md): work out the merge of its commit ${r.commit} without checking anything out, tell me what it brings, and run nothing from it until I say go. Work that needs room of its own goes in a side thread from here (create_thread), and what it finds comes back here.`;
}
