// hwt: a Team seat and a Pro plan can share one email (src/hwt/usage-twins.ts).
// On 19 Dec 2026 claude-3 (Team) and claude-4 (Pro), both signed in with one
// email, had each poll copy that login's windows onto the other, so claude-4 showed
// claude-3's "resets Sat 1 am" and the unused-week alert named the wrong reset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../../src/clock.ts';
import { nullLogger } from '../../src/log.ts';
import { LimitRecheck } from '../../src/limit-recheck.ts';
import { mayCopyReading } from '../../src/hwt/usage-twins.ts';
import type { Account, UsageWindow } from '../../src/protocol.ts';
import type { AgentAdapter } from '../../src/adapters/types.ts';

const T0 = Date.parse('2026-12-19T17:00:00.000Z');
const EMAIL = 'shared@example.org';
const week = (left: number, resetsAt: string): UsageWindow => ({ kind: 'weekly', title: 'Weekly', remainingPercent: left, resetsAt });
const TEAM_WEEK = week(96, '2026-12-26T01:00:00.000Z');
const PRO_WEEK = week(95, '2026-12-19T23:00:00.000Z');

function login(id: string, o: { plan?: string; window?: UsageWindow } = {}): Account {
  return {
    id,
    provider: 'claude',
    title: id,
    configDir: `/tmp/${id}`,
    email: EMAIL,
    yearToken: {},
    ...(o.plan ? { plan: o.plan } : {}),
    usage: { windows: o.window ? [o.window] : [], readAt: new Date(T0 - 3_600_000).toISOString(), source: 'live' },
  } as Account;
}

test('a reading is copied only to a login that could share its plan', () => {
  const reading = { plan: 'Team', windows: [TEAM_WEEK] };
  // Nothing to tell them apart (a token-only folder with no reading yet): as before.
  assert.equal(mayCopyReading(reading, login('twin')), true);
  assert.equal(mayCopyReading({ windows: [TEAM_WEEK] }, login('twin', { plan: 'Pro' })), true, 'a reading with no plan says nothing about it');
  // The same plan and the same weekly reset: one subscription.
  assert.equal(mayCopyReading(reading, login('twin', { plan: 'team', window: week(90, '2026-12-26T01:00:00.000Z') })), true);
  // A reset a rounded countdown away is the same reset.
  assert.equal(mayCopyReading(reading, login('twin', { window: week(90, '2026-12-26T01:00:30.000Z') })), true);
  // Another plan, or another weekly reset, is another limit whatever the email says.
  assert.equal(mayCopyReading(reading, login('twin', { plan: 'Pro' })), false);
  assert.equal(mayCopyReading(reading, login('twin', { window: PRO_WEEK })), false);
  assert.equal(mayCopyReading({ windows: [TEAM_WEEK] }, login('twin', { window: PRO_WEEK })), false, 'the weekly reset alone is enough');
});

function pass(accounts: Account[], read: (a: Account) => ReturnType<NonNullable<AgentAdapter['readLimits']>>) {
  const clock = new FakeClock(T0);
  const recorded: { id: string; plan?: string; resetsAt?: string }[] = [];
  const adapter = { provider: 'claude', readLimits: async (a: Account) => read(a) } as unknown as AgentAdapter;
  const r = new LimitRecheck({
    clock,
    log: nullLogger,
    accounts: () => accounts,
    adapters: { claude: adapter },
    record: (id, reading) => recorded.push({ id, plan: reading.plan, resetsAt: reading.windows[0]?.resetsAt }),
  });
  return { recorded, r };
}

test("two year-token logins on one email but different plans each keep their own reading", async () => {
  const accounts = [login('claude-3', { plan: 'Team', window: TEAM_WEEK }), login('claude-4', { plan: 'Pro', window: PRO_WEEK })];
  const { recorded, r } = pass(accounts, async (a) => ({
    kind: 'limits',
    windows: [a.id === 'claude-3' ? TEAM_WEEK : PRO_WEEK],
    email: EMAIL,
    plan: a.id === 'claude-3' ? 'Team' : 'Pro',
    blocked: false,
  }));
  await r.refreshNow({ force: true });
  assert.deepEqual(
    recorded.sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: 'claude-3', plan: 'Team', resetsAt: '2026-12-26T01:00:00.000Z' },
      { id: 'claude-4', plan: 'Pro', resetsAt: '2026-12-19T23:00:00.000Z' },
    ],
    "neither login's windows are copied onto the other",
  );
  r.stop();
});

test('a token-only folder on the same plan still takes the matching login\'s reading', async () => {
  const accounts = [login('interactive', { plan: 'Team', window: TEAM_WEEK }), login('token-only', { plan: 'Team', window: week(90, '2026-12-26T01:00:00.000Z') })];
  const { recorded, r } = pass(accounts, async (a) =>
    a.id === 'token-only' ? null : { kind: 'limits', windows: [TEAM_WEEK], email: EMAIL, plan: 'Team', blocked: false });
  await r.refreshNow({ force: true });
  assert.deepEqual(recorded.map((x) => x.id), ['interactive', 'token-only']);
  r.stop();
});
