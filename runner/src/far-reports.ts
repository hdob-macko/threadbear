// Replies from threads this Mac started on other runners, passed back to the
// thread that started them (docs/protocol/runners.md, "Asking another runner",
// "Reporting back").
//
// The main Mac's create_thread with a runner starts the thread there through
// the relay. A runner on a runner key (the Pixel, the cloud) can't message
// this Mac's threads, so the started thread's send_message to its starter
// said "No thread" and its report never came (20 Nov 2026). This Mac can
// read that thread's rows in the backend, so it looks at them on a timer of
// its own (the sidebar's list is watched only while an app is connected,
// and the relay knows a thread only once that list has it) and, for each
// turn there that has ended, sends the reply it ended with to the starter,
// as an agent's message. The started thread is told so in its first line.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { atomicWriteFileSync } from './fsutil.ts';
import { AGENT_MESSAGE_PREFIX, sentByAgent, type PermissionMode } from './protocol.ts';
import { ceilingMode } from './runner/ceiling.ts';
import { holdOfNote, isModeLiftNote } from './runner/outside.ts';
import { senderPrefix } from './runner/nested.ts'; // hwt: messaged watches
import { HWT_NOT_HELD } from './hwt/not-held.ts'; // hwt: messaged watches

type Rec = {
  threadId: string;
  runnerId?: string;
  runnerName: string;
  starter: string;
  // The most access the starter may have when a reply reaches its agent:
  // what it had when it started the thread there (or the thread's own mode,
  // if that was more), saved on this Mac, never read from the backend or
  // the other runner. Raised above it since, a reply is Mike's to read
  // instead (runner/ceiling.ts; Daybreak finding 163). A watch saved before
  // this (22 Nov 2026) counts as the least, Ask.
  by?: PermissionMode;
  // The starter was held back by outside content as it started the thread
  // there: its replies hold the starter back too (runner/outside.ts).
  outside?: string;
  // When an email held it back there, from its runner's notes (holds):
  // each mark and lift with its row's seq, oldest first (`held` unset for a
  // lift), the newest row they were read up to, and whether older ones
  // were let go.
  holds?: { seq: number; held?: string; gap?: true; byMode?: true; turn?: string }[];
  holdsCut?: true;
  notesSeq?: number;
  at: number;
  // When its row was last there, and when its starter was last here, by
  // this Mac's clock.
  seenAt?: number;
  starterAt?: number;
  // Its row's lastActivityAt as last read, and when (this Mac's clock) it
  // last changed: a thread busy lately is looked at every tick.
  activity?: string;
  changedAt?: number;
  nextAt?: number;
  // The newest turn passed on, and a hash of the reply that went with each
  // of the last few: if a turn's rows change later (its last reply reached
  // the backend late, even with the next turn's) the new reply follows.
  sentTurn?: string;
  hashes?: Record<string, string>;
  // The newest turn's reply as last seen, sent once a second look finds it
  // the same: the row can say the turn ended before its last reply arrives.
  pending?: string;
  // When replies were passed on lately, to cap them.
  sends?: number[];
  // hwt: watched because an agent here messaged it, not because this Mac
  // started it. It owes the turn its message went into: the one with the
  // message's row (after afterSeq, the thread's newest row as it went),
  // kept as owedTurn once found. Each message its starter sends owes a
  // reply (asked; a send that failed, failed): one turn answers every one
  // that went into it (answered), and the watch ends once none is owed.
  messaged?: true;
  afterSeq?: number;
  owedTurn?: string;
  owedSeq?: number;
  asked?: number;
  answered?: number;
  failed?: number;
};

// hwt: replies a messaged watch still owes (a watch from before counts had one).
const owedOf = (r: Rec) => (r.asked ?? 1) - (r.answered ?? 0) - (r.failed ?? 0);

// hwt: what addMessaged answers: an undo for a send that then fails, or the
// thread already watched for another thread here, whose replies go there.
export type MessagedWatch = (() => void) | { elsewhere: string };

// A message row as the backend keeps it (relay.ts RelayRow).
export type FarRow = { seq: number; role: string; text: string; origin?: string; turn?: string; toolKind?: string; summary?: boolean; plan?: boolean };

export type FarReportsDeps = {
  file: string;
  // That thread's row, or null when the backend has none.
  row: (threadId: string) => Promise<{ status: string; runnerId?: string; lastActivityAt?: string; title?: string } | null>;
  // Its newest message rows, oldest first.
  rows: (threadId: string) => Promise<FarRow[]>;
  // A page of its rows after `afterSeq`, the runner's notes among them,
  // oldest first, and whether there are more.
  rowsAfter: (threadId: string, afterSeq: number) => Promise<{ rows: FarRow[]; hasMore: boolean }>;
  // This runner's id, and another's name.
  self: () => string;
  runnerName: (runnerId: string) => string | undefined;
  // Whether the starter is one of this runner's threads.
  has: (starter: string) => boolean;
  // `ceiling`: Rec.by, as a mode (runner/ceiling.ts).
  deliver: (starter: string, text: string, ceiling: PermissionMode, outside?: string) => void;
  // False while sync is off, and on a draining runner, whose replacement
  // does this.
  active: () => boolean;
  log: { warn: (msg: string, data?: Record<string, unknown>) => void };
  now: () => number;
};

export const TICK_MS = 15_000;
// How many of a thread's newest rows are read.
export const ROWS = 100;
// Pages of rows (the backend's most, 200 each) one look reads for notes.
const NOTE_PAGES = 10;
// Marks and lifts kept per thread.
const HOLDS_KEPT = 200;
// A thread quiet this long is looked at every five minutes, not every tick.
const HOT_MS = 30 * 60_000;
const COLD_MS = 5 * 60_000;
// Gone from the backend, or quiet, this long and it's forgotten; a starter
// gone from here (deleted) a day.
const FORGET_MS = 30 * 24 * 3600_000;
const STARTER_GONE_MS = 24 * 3600_000;
// A tampered runner can end turns as fast as it likes; each wakes the
// starter, so a day's replies are capped.
const MAX_PER_DAY = 40;
const MAX_REPLY = 20_000;
const RUNNING = new Set(['running', 'starting', 'waiting']);
// hwt: how long a messaged watch waits for its message to reach a turn there.
const OWED_WAIT_MS = 7 * 24 * 3600_000;

// What's been passed on, to tell whether another process passed on more.
const mark = (r: Rec) => `${r.sentTurn ?? ''}:${JSON.stringify(r.hashes ?? {})}`;
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

// Words from the other runner, in the header's quotes: nothing that could
// end the quotes or the brackets, on one line.
const plain = (s: string, max: number) => s.replace(/[\s"[\]()]+/g, ' ').trim().slice(0, max).trim();

// How one of these reads, for telling it from another thread's message
// (Runner.noteFromThread).
export const FAR_REPORT = /^[^\n]*\n\nFrom [^\n]*?, where this thread (?:started|messaged) it\. /;
export function farReportText(p: { title: string; threadId: string; runnerName: string; reply: string; again?: boolean; messaged?: boolean }): string {
  const title = plain(p.title, 80) || 'Untitled';
  const runner = plain(p.runnerName, 40) || 'another runner';
  const reply = p.reply.length > MAX_REPLY ? `${p.reply.slice(0, MAX_REPLY)}\n\n[cut: read_thread ${p.threadId} has the rest]` : p.reply;
  const what = p.again ? 'Its reply as its turn ended, again: more of it reached the backend after the first was passed on.' : 'Its reply as its turn ended,';
  return `${AGENT_MESSAGE_PREFIX}"${title}" (${p.threadId.slice(0, 8)})]\n\nFrom ${runner}, where this thread ${p.messaged ? 'messaged' : 'started'} it. ${what} passed on by this Mac's runner (thread ${p.threadId}):\n\n${reply}`;
}

// A turn's reply from its rows: its last words, past the MCP tool calls
// after them (end_turn's, a pin, a picked option: every threadbear tool's
// row is `mcp`). end_turn's summary (its bullets) stands in when there are
// none: words before another kind of tool call (a command, a read, an
// edit) are narration, and words before a message Mike sent into the
// running turn were what he changed.
export function replyOf(rows: FarRow[], turn: string): string {
  const mine = rows.filter((r) => r.turn === turn);
  const said: string[] = [];
  const summary: string[] = [];
  for (const r of [...mine].reverse()) {
    if (r.role === 'tool') {
      if (said.length || r.toolKind !== 'mcp') break;
      continue;
    }
    if (r.role === 'user') break;
    if (r.role !== 'assistant' || !r.text.trim()) continue;
    if (r.summary && !said.length) summary.unshift(r.text);
    else if (!r.summary) said.unshift(r.text);
  }
  return (said.length ? said : summary).join('\n\n') || '(Its turn ended with no reply.)';
}

// The turns in a page of rows, oldest first.
export function turnsOf(rows: FarRow[]): string[] {
  const out: string[] = [];
  for (const r of rows) if (r.turn && out[out.length - 1] !== r.turn && !out.includes(r.turn)) out.push(r.turn);
  return out;
}

export class FarReports {
  private deps: FarReportsDeps;
  private ticking = false;

  constructor(deps: FarReportsDeps) {
    this.deps = deps;
  }

  private read(): Map<string, Rec> {
    const recs = new Map<string, Rec>();
    try {
      const raw = JSON.parse(fs.readFileSync(this.deps.file, 'utf8')) as unknown;
      if (Array.isArray(raw)) for (const r of raw as Rec[]) if (typeof r?.threadId === 'string' && typeof r.starter === 'string') recs.set(r.threadId, r);
    } catch {
      // None yet.
    }
    return recs;
  }

  // Read again before each write, so what another process (a handover's
  // other runner) wrote meanwhile stays.
  private write(rec: Rec | undefined, dropped?: string): void {
    const recs = this.read();
    if (rec) recs.set(rec.threadId, rec);
    if (dropped) recs.delete(dropped);
    try {
      atomicWriteFileSync(this.deps.file, JSON.stringify([...recs.values()]));
    } catch (e) {
      this.deps.log.warn("couldn't save far-reports.json", { error: String((e as Error)?.message ?? e) });
    }
  }

  add(p: { threadId: string; runnerId?: string; runnerName: string; starter: string; by: PermissionMode; outside?: string }): void {
    // A thread already watched keeps its starter: another runner naming one
    // of its threads as new again can't send its replies elsewhere.
    if (this.read().has(p.threadId)) return;
    // Its notes are read from its first row (readHolds).
    this.write({ ...p, notesSeq: 0, at: this.deps.now() });
  }

  /**
   * hwt: an agent here is about to message another runner's thread, which
   * can't message back (a runner key). Watches it for the reply that
   * follows: its newest row now is the line, read before the message goes.
   * Answers an undo for a send that fails. A thread already watched keeps
   * its starter, as add's does: its next message from that starter owes
   * one more reply, and another thread here is told where they go.
   */
  async addMessaged(p: { threadId: string; runnerId?: string; runnerName: string; starter: string; by: PermissionMode; outside?: string }): Promise<MessagedWatch> {
    const had = this.read().get(p.threadId);
    if (had) return this.again(had, p.starter);
    let rows: FarRow[];
    try {
      rows = await this.deps.rows(p.threadId);
    } catch (e) {
      // Said here, as the send goes on without the watch (19 Dec review, finding 8).
      this.deps.log.warn("couldn't watch another runner's thread for the reply to a message, so it won't come back by itself", { threadId: p.threadId, starter: p.starter, error: String((e as Error)?.message ?? e) });
      throw e;
    }
    const afterSeq = rows.reduce((m, r) => Math.max(m, r.seq), 0);
    const now = this.read().get(p.threadId);
    if (now) return this.again(now, p.starter);
    // Holds are read from its first row, as add's: an email that held it
    // back before the message still holds back what it says now.
    this.write({ ...p, notesSeq: 0, at: this.deps.now(), messaged: true, afterSeq, asked: 1 });
    return () => this.unsent(p.threadId, p.starter);
  }

  // hwt: a message to a thread already watched (19 Dec review, finding 8).
  // Its starter's: one reply more is owed, or none if every turn's comes
  // back already (this Mac started it). Another thread's: told where the
  // replies go, as a watch can't be taken over.
  private again(rec: Rec, starter: string): MessagedWatch {
    if (rec.starter !== starter) return { elsewhere: rec.starter };
    if (!rec.messaged) return () => {};
    rec.asked = (rec.asked ?? 1) + 1;
    rec.at = this.deps.now();
    rec.nextAt = 0;
    this.write(rec);
    return () => this.unsent(rec.threadId, starter);
  }

  // hwt: a send that failed once its watch was armed owes nothing; a watch
  // owing nothing that never passed a reply on goes.
  private unsent(threadId: string, starter: string): void {
    const rec = this.read().get(threadId);
    if (!rec?.messaged || rec.starter !== starter) return;
    rec.failed = (rec.failed ?? 0) + 1;
    if (owedOf(rec) <= 0 && !rec.answered) this.write(undefined, threadId);
    else this.write(rec);
  }

  /**
   * hwt: a messaged thread's one reply: the turn its message went into, the
   * one with the message's row. Not the first turn with a row after the
   * line: one that had ended there before the message can still be reaching
   * the backend, and its reply went back instead (19 Dec review, finding 3).
   * Waits until the thread's holds are all read, so a long thread's reply
   * isn't held back only for being long. False once passed on or let go.
   */
  private async lookMessaged(rec: Rec, title: string | undefined, newest: FarRow[], running: boolean, now: number, before: string): Promise<boolean> {
    const owed = await this.owedRows(rec, newest);
    if (!owed) {
      // Refused there, or kept for Harry and never let through.
      if (now - rec.at <= OWED_WAIT_MS) return true;
      this.deps.log.warn("stopped waiting for the reply to a message to another runner's thread", { threadId: rec.threadId, starter: rec.starter });
      return false;
    }
    const { turn, rows, ended } = owed;
    // Ended once a later turn has a row. The newest turn isn't while the
    // thread runs, and goes once a second look finds it the same, as look's.
    if (!ended && running) return true;
    const reply = replyOf(rows, turn);
    // Kept while its holds are read, so the next look goes straight on.
    if (!ended) {
      const key = `${turn}:${hash(reply)}`;
      if (rec.pending !== key) {
        rec.pending = key;
        rec.nextAt = 0;
        return true;
      }
    }
    // Passed on by the other runner of a handover, which let it go.
    const there = this.read().get(rec.threadId);
    if (!there) return false;
    if (mark(there) !== before || !this.deps.active()) return true;
    if (!(await this.readHolds(rec))) {
      rec.nextAt = 0;
      return true;
    }
    const seqs = rows.filter((r) => r.turn === turn).map((r) => r.seq);
    const outside = (typeof rec.outside === 'string' && rec.outside ? rec.outside : undefined) ?? this.heldFor(rec, turn, Math.min(...seqs), Math.max(...seqs), true);
    this.deps.deliver(rec.starter, farReportText({ title: title ?? 'a thread', threadId: rec.threadId, runnerName: rec.runnerName, reply, messaged: true }), ceilingMode(rec.by), outside);
    // This turn answers every message of its starter's that went into it.
    // One sent since owes a reply of its own: the line moves past this turn
    // and the watch goes on (19 Dec review, finding 8).
    const id8 = rec.starter.slice(0, 8);
    const after = rec.afterSeq ?? 0;
    const into = rows.filter((r) => r.turn === turn && r.role === 'user' && r.seq > after && senderPrefix(r.text) === id8).length;
    rec.answered = (rec.answered ?? 0) + Math.max(1, into);
    rec.sentTurn = turn;
    rec.afterSeq = Math.max(after, ...seqs);
    delete rec.owedTurn;
    delete rec.owedSeq;
    delete rec.pending;
    rec.at = now;
    return owedOf(rec) > 0;
  }

  // hwt: the turn a messaged thread owes, rows enough for its reply and
  // holds, and whether a later turn has started there; undefined until the
  // message has a row in a turn there. Its row starts with the line
  // send_message puts first, with the sender's short id (senderPrefix):
  // only a runner writes a row's turn, and nobody else's line has that id.
  // The newest page is enough unless a page of rows has come since.
  private async owedRows(rec: Rec, newest: FarRow[]): Promise<{ turn: string; rows: FarRow[]; ended: boolean } | undefined> {
    const after = rec.afterSeq ?? 0;
    const id8 = rec.starter.slice(0, 8);
    const take = (found: FarRow[]) => {
      // Not the turn last passed on: a row of it that reached the backend late is answered already.
      const r = rec.owedTurn ? undefined : found.find((x) => x.role === 'user' && x.seq > after && x.turn && x.turn !== rec.sentTurn && senderPrefix(x.text) === id8);
      if (r) {
        rec.owedTurn = r.turn;
        rec.owedSeq = r.seq;
      }
    };
    take(newest);
    let rows = newest;
    if (newest.length >= ROWS && newest[0]!.seq > (rec.owedSeq ?? after + 1)) {
      const read: FarRow[] = [];
      let from = rec.owedSeq !== undefined ? rec.owedSeq - 1 : after;
      for (let i = 0; i < NOTE_PAGES; i++) {
        const page = await this.deps.rowsAfter(rec.threadId, from);
        read.push(...page.rows);
        take(page.rows);
        if (rec.owedTurn && page.rows.some((r) => r.seq > rec.owedSeq! && r.turn && r.turn !== rec.owedTurn)) break;
        if (!page.hasMore || !page.rows.length) break;
        from = page.rows[page.rows.length - 1]!.seq;
      }
      const seen = new Set(read.map((r) => r.seq));
      rows = [...read, ...newest.filter((r) => !seen.has(r.seq))].sort((a, b) => a.seq - b.seq);
    }
    const turn = rec.owedTurn;
    if (!turn || rec.owedSeq === undefined) return undefined;
    const owedSeq = rec.owedSeq;
    return { turn, rows, ended: rows.some((r) => r.seq > owedSeq && r.turn && r.turn !== turn) };
  }

  // hwt: a messaged watch as a look leaves it, with what was written while
  // the look ran (19 Dec review, finding 8). A watch let go meanwhile (a
  // send that failed) stays gone (tick); a message sent meanwhile still
  // owes its reply, so the watch stays; one owing nothing goes. Sends and
  // failed sends only ever go up, so the larger count stands.
  private mergeOwed(rec: Rec, now: Rec, keep: boolean): boolean {
    if (now.messaged && now.starter === rec.starter) {
      const more = (now.asked ?? 1) > (rec.asked ?? 1);
      rec.asked = Math.max(rec.asked ?? 1, now.asked ?? 1);
      rec.failed = Math.max(rec.failed ?? 0, now.failed ?? 0);
      if (more) {
        rec.at = Math.max(rec.at, now.at);
        rec.nextAt = 0;
        keep = true;
      }
    }
    return keep && owedOf(rec) > 0;
  }

  watching(): string[] {
    return [...this.read().keys()];
  }

  /** Looks at each watched thread that's due. */
  async tick(): Promise<void> {
    if (this.ticking || !this.deps.active()) return;
    this.ticking = true;
    try {
      for (const id of this.read().keys()) {
        // Each as the file has it now, and saved as soon as it's looked at.
        const rec = this.read().get(id);
        if (!rec || (rec.nextAt ?? 0) > this.deps.now()) continue;
        const before = mark(rec);
        try {
          let keep = await this.look(rec, before);
          // What another process (a handover's other runner) passed on
          // meanwhile stands: this look's view of it is old.
          const now = this.read().get(id);
          if (now && mark(now) !== before && mark(now) !== mark(rec)) continue;
          if (rec.messaged) {
            if (!now) continue;
            keep = this.mergeOwed(rec, now, keep); // hwt
          }
          if (keep) this.write(rec);
          else this.write(undefined, rec.threadId);
        } catch (e) {
          // Looked at again next tick.
          this.deps.log.warn("couldn't pass on another runner's reply", { threadId: rec.threadId, starter: rec.starter, error: String((e as Error)?.message ?? e) });
        }
        if (!this.deps.active()) return;
      }
    } finally {
      this.ticking = false;
    }
  }

  // Its runner's marks and lifts (runner/outside.ts), as the backend
  // mirrors their notes, read on from where the last look got to, so one
  // long off the newest page still counts. True once all are read; more
  // than a look can read waits for later looks. Each look starts at the
  // last row read before (the thread's first, seq 1, for a watch made as
  // it started there): one the backend has let go since (it drops a
  // runner's oldest rows past its allowance, convex/sync.ts) may have
  // taken a mark with it, so everything after the last row read counts as
  // held until a lift, or a message of Mike's there, which would have
  // lifted one (an unmarked thread says nothing as he writes) (Codex's
  // sixth and seventh reviews). A watch from before this has no anchor.
  private async readHolds(rec: Rec): Promise<boolean> {
    const read = typeof rec.notesSeq === 'number' ? rec.notesSeq : undefined;
    // 0: nothing read yet, from its first row.
    const anchor = read === 0 ? 1 : read;
    let after = anchor === undefined ? -1 : anchor - 1;
    const holds = Array.isArray(rec.holds) ? rec.holds : [];
    for (let i = 0; i < NOTE_PAGES; i++) {
      const { rows, hasMore } = await this.deps.rowsAfter(rec.threadId, after);
      const last = holds.at(-1);
      if (i === 0 && anchor !== undefined && rows[0]?.seq !== anchor && (rows.length || read !== 0) && !(last?.gap && last.seq === (read ?? 0) + 1)) {
        holds.push({ seq: (read ?? 0) + 1, held: 'outside', gap: true });
        this.deps.log.warn("another runner's thread lost rows the hold is read from, so its replies are held back", { threadId: rec.threadId });
      }
      for (const r of rows) {
        if (read !== undefined && r.seq <= read) continue;
        // hwt: its runner saying nothing holds it back counts as a lift (hwt/not-held.ts).
        const said = r.role === 'note' ? (r.text === HWT_NOT_HELD ? null : holdOfNote(r.text)) : undefined;
        if (said !== undefined) holds.push({ seq: r.seq, ...(said ? { held: said } : {}), ...(said === null && isModeLiftNote(r.text) ? { byMode: true, ...(r.turn ? { turn: r.turn } : {}) } : {}) });
        else if (holds.at(-1)?.gap && r.role === 'user' && (r.origin === undefined || r.origin === 'phone') && !sentByAgent(r.text)) holds.push({ seq: r.seq });
      }
      if (rows.length) {
        after = rows[rows.length - 1]!.seq;
        rec.notesSeq = Math.max(after, read ?? -1);
      }
      if (holds.length > HOLDS_KEPT) {
        holds.splice(0, holds.length - HOLDS_KEPT);
        rec.holdsCut = true;
      }
      rec.holds = holds;
      if (!hasMore || !rows.length) return true;
    }
    return false;
  }

  // Whether an email held the thread back in a turn (its rows `first` to
  // `last`): marked in it, or held as it began and not lifted in it (Mike's
  // message starting it). A lift after it doesn't count, as what it said
  // came while held (Gemini's fifth review). Not yet read, or let go, it's
  // held.
  private heldFor(rec: Rec, turn: string, first: number, last: number, allRead: boolean): string | undefined {
    if (!allRead && last > (rec.notesSeq ?? -1)) return 'outside';
    const holds = rec.holds ?? [];
    if (rec.holdsCut && (!holds.length || first < holds[0]!.seq)) return 'outside';
    let held: string | undefined;
    for (const h of holds) {
      if (h.seq > last) break;
      // A mid-turn Full-access pick lifts the hold without a new user turn,
      // so text written earlier in this same turn stays held (even when a long
      // turn's newest page starts after the lift note); later turns start clear.
      if (h.byMode && ((h.turn && h.turn === turn) || (!h.turn && h.seq >= first))) continue;
      if (h.seq >= first && h.held) return h.held;
      held = h.held;
    }
    return held;
  }

  // False once it's to be forgotten.
  private async look(rec: Rec, start: string): Promise<boolean> {
    const now = this.deps.now();
    let before = start;
    const row = await this.deps.row(rec.threadId);
    if (!row) return now - (rec.seenAt ?? rec.at) <= FORGET_MS;
    // Moved to this Mac: its own send_message reaches the starter from
    // here. Moved to another runner, it's followed there.
    if (row.runnerId && row.runnerId === this.deps.self()) return false;
    if (row.runnerId && row.runnerId !== rec.runnerId) {
      rec.runnerId = row.runnerId;
      rec.runnerName = this.deps.runnerName(row.runnerId) ?? rec.runnerName;
    }
    rec.seenAt = now;
    if (row.lastActivityAt !== rec.activity) {
      rec.activity = row.lastActivityAt;
      rec.changedAt = now;
    }
    const quiet = now - (rec.changedAt ?? rec.at);
    if (quiet > FORGET_MS) return false;
    const running = RUNNING.has(row.status);
    rec.nextAt = running || rec.pending || quiet < HOT_MS ? 0 : now + COLD_MS;
    // Its starter on the other runner of a handover comes here soon; one
    // gone a day was deleted.
    if (this.deps.has(rec.starter)) rec.starterAt = now;
    else return now - (rec.starterAt ?? rec.at) <= STARTER_GONE_MS;
    const rows = await this.deps.rows(rec.threadId);
    if (rec.messaged) return this.lookMessaged(rec, row.title, rows, running, now, before); // hwt
    const turns = turnsOf(rows);
    // While it runs, its newest turn isn't done.
    const done = running ? turns.slice(0, -1) : turns;
    const from = rec.sentTurn ? turns.indexOf(rec.sentTurn) : -1;
    // Any passed on whose reply has changed since (more of it reached the
    // backend late; a reply is taken from a turn's end, so one whose start
    // is off the page reads the same), then every turn after the last one passed on: all of them on
    // this page if that one is older.
    const hashes = rec.hashes ?? {};
    const changed = done.filter((t, i) => i <= from && hashes[t] !== undefined && hashes[t] !== hash(replyOf(rows, t)));
    const todo = [...changed, ...done.slice(from + 1)];
    if (!todo.length) {
      rec.pending = undefined;
      return true;
    }
    let allRead: boolean | undefined;
    for (const turn of todo) {
      const reply = replyOf(rows, turn);
      // The newest turn, ended only by its row's status, goes once a second
      // look finds it the same. One another turn followed has ended.
      if (turn === turns[turns.length - 1]) {
        const key = `${turn}:${hash(reply)}`;
        if (rec.pending !== key) {
          rec.pending = key;
          rec.nextAt = 0;
          return true;
        }
        rec.pending = undefined;
      }
      // Passed on meanwhile by the other runner of a handover.
      const there = this.read().get(rec.threadId);
      if ((there && mark(there) !== before) || !this.deps.active()) return true;
      rec.sends = (rec.sends ?? []).filter((t) => now - t < 24 * 3600_000);
      if (rec.sends.length >= MAX_PER_DAY) this.deps.log.warn('not passing on another reply from that thread today', { threadId: rec.threadId, starter: rec.starter });
      else {
        // Held back by its starter, or by an email that reached it there
        // since (Codex's fourth and fifth reviews).
        allRead ??= await this.readHolds(rec);
        const seqs = rows.filter((r) => r.turn === turn).map((r) => r.seq);
        const outside = (typeof rec.outside === 'string' && rec.outside ? rec.outside : undefined) ?? this.heldFor(rec, turn, Math.min(...seqs), Math.max(...seqs), allRead);
        this.deps.deliver(rec.starter, farReportText({ title: row.title ?? 'a thread', threadId: rec.threadId, runnerName: rec.runnerName, reply, again: hashes[turn] !== undefined }), ceilingMode(rec.by), outside);
        rec.sends.push(now);
      }
      if (turns.indexOf(turn) > turns.indexOf(rec.sentTurn ?? '')) rec.sentTurn = turn;
      hashes[turn] = hash(reply);
      rec.hashes = Object.fromEntries(Object.entries(hashes).slice(-20));
      this.write(rec);
      before = mark(rec);
    }
    return true;
  }
}
