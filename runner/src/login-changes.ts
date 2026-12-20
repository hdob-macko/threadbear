// A thread's moves to another login or model, and who made each
// (docs/protocol/threads.md, "Login changes"). On 19 Dec 2026 a thread whose
// first turn had failed moved to another login with nothing to show it: with
// no session there was no handoff, so no "takes over" line either, and
// nothing said who had asked. Now every such move is kept on the record
// (rec.loginChanges), put on the summary (lastLoginChange) and said in a
// note every client shows, phones included.
//
// Who it was is the runner's to say, from how the call reached it: an agent's
// key or tools (rpc-gate.ts, threadbear-mcp.ts), this Mac's app or tb (rpc.ts),
// the main Mac or a phone through Convex (sync.ts), a pool's own pick
// (pools.ts, moveLogin) or the runner itself. A `changedBy` a caller sends
// is dropped; only a runner handing over passes one on (rpc.ts).
import type { LoginChange, LoginChangeBy } from './protocol.ts';
import type { ThreadRecord } from './store.ts';
import { shortWhen } from './place-notes.ts';

export const LOGIN_CHANGES_KEPT = 20;

// How a login change's note starts. The app never folds it into a turn's
// work (RowContent::is_login_note in desktop/core): keep the two in step.
export const LOGIN_CHANGED_START = 'Login changed: ';

// A changedBy passed on by another runner, checked field by field; anything
// else is no answer.
export function parseChangedBy(v: unknown): LoginChangeBy | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const device = typeof o.device === 'string' && o.device ? { device: o.device.slice(0, 80) } : {};
  switch (o.kind) {
    case 'mac':
      return { kind: 'mac', ...device };
    case 'phone':
      return { kind: 'phone', ...device };
    case 'agent':
      return { kind: 'agent', ...(typeof o.threadId === 'string' && o.threadId ? { threadId: o.threadId.slice(0, 80) } : {}) };
    case 'pool':
      return { kind: 'pool' };
    case 'runner':
      return { kind: 'runner' };
    default:
      return undefined;
  }
}

// Kept newest last, the last LOGIN_CHANGES_KEPT.
export function recordLoginChange(rec: Pick<ThreadRecord, 'loginChanges'>, change: LoginChange): void {
  const all = [...(rec.loginChanges ?? []), change];
  rec.loginChanges = all.slice(-LOGIN_CHANGES_KEPT);
}

// "from the phone or website", "by an agent in thread 1a2b3c4d", ...
// `threadId`: the thread the change is to, so its own agent reads as such.
export function changedByWords(by: LoginChangeBy, threadId?: string): string {
  switch (by.kind) {
    case 'mac':
      return by.device === 'tb' ? 'from tb on the command line' : by.device === 'main Mac' ? 'from the main Mac' : 'from the Mac app';
    case 'phone':
      return 'from the phone or website';
    case 'agent':
      if (!by.threadId) return 'by an agent';
      return by.threadId === threadId ? "by this thread's agent" : `by an agent in thread ${by.threadId.slice(0, 8)}`;
    case 'pool':
      return 'by its pool';
    case 'runner':
      return 'by Threadbear';
  }
}

// "Login changed: claude-4 → claude-main · from the phone or website · Sun 20 Dec, 5:24 pm."
// A model-only change says "Model changed:" and folds like any other note.
export function loginChangedNote(o: {
  change: LoginChange;
  threadId: string;
  accountTitle: (id: string) => string;
  modelTitle: (model: string | undefined, accountId: string) => string;
  now: number;
  timeZone: string;
}): string {
  const { change } = o;
  const tail = ` · ${changedByWords(change.by, o.threadId)} · ${shortWhen(o.now, o.timeZone)}.`;
  const modelMoved = change.fromModel !== change.toModel;
  const fromModel = o.modelTitle(change.fromModel, change.fromAccountId);
  const toModel = o.modelTitle(change.toModel, change.toAccountId);
  if (change.fromAccountId !== change.toAccountId) {
    const models = modelMoved && fromModel !== toModel ? `, ${fromModel} → ${toModel}` : '';
    return `${LOGIN_CHANGED_START}${o.accountTitle(change.fromAccountId)} → ${o.accountTitle(change.toAccountId)}${models}${tail}`;
  }
  return `Model changed: ${fromModel} → ${toModel}${tail}`;
}
