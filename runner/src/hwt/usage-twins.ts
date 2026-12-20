// hwt (Harry, 19 Dec 2026): a usage reading of one Claude login may stand in for a
// year-token login with the same email only when the two really share a plan.
//
// limit-recheck.ts copies a login's plan reading onto any year-token login with the same
// email, for a token-only folder with no sign-in of its own to read. claude-3 (a Team seat)
// and claude-4 (a personal Pro plan) are both signed in with one email, so every
// poll of one wrote its windows over the other's: claude-4 showed claude-3's week ("resets
// Sat 1 am", and a Fable week a Pro plan doesn't have) and claude-3 showed claude-4's, so
// the unused-week alert named a reset that belonged to the other login. Two logins on one
// subscription share their weekly reset to the minute, and a plan is Pro or Team or Max, so
// either one differing proves they aren't the same limit.
import type { Account, UsageWindow } from '../protocol.ts';

// Readings of one reset can differ by a rounded countdown (spare-week.ts RESET_JITTER_MS).
const RESET_JITTER_MS = 60_000;

function weeklyReset(windows: readonly UsageWindow[] | undefined): number | undefined {
  const at = windows?.find((w) => w.kind === 'weekly' && w.resetsAt)?.resetsAt;
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
}

export function mayCopyReading(reading: { plan?: string; windows: readonly UsageWindow[] }, twin: Pick<Account, 'plan' | 'usage'>): boolean {
  if (reading.plan && twin.plan && reading.plan.trim().toLowerCase() !== twin.plan.trim().toLowerCase()) return false;
  const there = weeklyReset(reading.windows);
  const here = weeklyReset(twin.usage?.windows);
  if (there !== undefined && here !== undefined && Math.abs(there - here) > RESET_JITTER_MS) return false;
  return true;
}
