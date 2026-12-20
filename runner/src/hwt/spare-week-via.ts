// hwt (Harry's fork, 20 Dec 2026): a spare-week job runs through Magpie, never on the raw login.
//
// Harry: the work the "week about to go unused" alert suggests and starts must run through a Magpie
// connection, not straight on a Claude login. Magpie is what adds his global instructions, session
// memory, skills and Executor; claude-1 to claude-4 have none of those. But the alert is about one
// login's week, and the job has to spend that week and no other.
//
// Magpie can't pin one account by model name (`claude/claude-opus-5-5#<account>` is a 404 from the
// gateway; only a pool's own members can name an account), so each Claude subscription has a pool
// of its own on the hub with that account as its one member and no fallback. runner.json says which
// pool is which login's, and which Threadbear login talks to the hub:
//
//   "hwt": { "spareWeekVia": { "login": "magpie", "pools": {
//     "claude-1": "group/claude-harry-only", "claude-2": "group/claude-team-only" } } }
//
// Not set: the alert is Mike's, and starts its threads on the login the week belongs to. Set: the
// thread and every job it starts run on `login`, pinned to that pool's model. A login with no pool
// (a plan that isn't on the hub) is told to the person and nothing starts, never a fallback to the
// raw login. Read each time, so changing it needs no restart. docs/hwt-spare-week.md.
import { peekRunnerJson } from '../config.ts';
import type { Account } from '../protocol.ts';

export type SpareWeekVia = {
  // The Threadbear login that runs through the hub ("magpie").
  login: string;
  // Each spare login's week, as the hub's one-account pool that spends it ("group/claude-harry-only").
  pools: Record<string, string>;
  // Set when runner.json asked for this and got it wrong: every login then has a problem, so a typo
  // can't quietly bring back the raw login.
  problem?: string;
};

export type Route = {
  // The login the thread and its jobs run on, and the model they are pinned to.
  accountId: string;
  model: string;
  pool: string;
};

export type RouteOutcome =
  | { route: Route }
  // transient: the same call may work in a minute (a model list still loading), so it isn't given up on.
  // refresh: the login whose model list to read again.
  | { problem: string; transient?: true; refresh?: string };

const BAD = 'runner.json hwt.spareWeekVia needs a "login" (the Threadbear login that runs through Magpie) and "pools" (each login and the hub pool that spends its week), so nothing was started.';

// runner.json `hwt.spareWeekVia`, or undefined when it isn't there. One that is there but wrong is
// kept as a problem rather than dropped.
export function parseVia(raw: unknown): SpareWeekVia | undefined {
  if (raw === undefined || raw === null) return undefined;
  const o = typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
  const login = typeof o?.login === 'string' ? o.login.trim() : '';
  const list = o?.pools && typeof o.pools === 'object' && !Array.isArray(o.pools) ? (o.pools as Record<string, unknown>) : undefined;
  if (!login || !list) return { login: '', pools: {}, problem: BAD };
  const pools: Record<string, string> = {};
  for (const [id, pool] of Object.entries(list)) {
    if (typeof pool !== 'string' || !pool.trim()) return { login: '', pools: {}, problem: BAD };
    pools[id] = pool.trim();
  }
  return { login, pools };
}

type WithHwt = { hwt?: { spareWeekVia?: unknown } };

export function readSpareWeekVia(home: string): SpareWeekVia | undefined {
  try {
    return parseVia((peekRunnerJson(home) as WithHwt).hwt?.spareWeekVia);
  } catch {
    return undefined;
  }
}

// The picker id the pool has in the login's model list: Claude Code adds "[1m]" to a model that has
// a million-token window, and a pool that doesn't has none.
function poolModel(account: Account, pool: string): string | undefined {
  const ids = [`${pool}[1m]`, pool];
  for (const id of ids) {
    const row = account.models?.find((m) => m.id === id || m.model === id);
    if (row) return row.id;
  }
  return undefined;
}

// Whether `spare`'s week goes through a pool at all: a Claude login, other than the Magpie login
// itself (which already runs through the hub, and whose reading is whichever account answered). Codex
// and the other labs have no pools on the hub, so their weeks start as Mike's alert would.
export function viaApplies(via: SpareWeekVia, spare: Pick<Account, 'id' | 'provider'>): boolean {
  return spare.provider === 'claude' && spare.id !== via.login;
}

// Where the thread and its jobs for `spare`'s week run: the via login, on that login's pool. Or why
// they can't.
export function routeFor(via: SpareWeekVia, spare: string, accounts: readonly Account[]): RouteOutcome {
  if (via.problem) return { problem: via.problem };
  const pool = via.pools[spare];
  if (!pool) {
    return { problem: `${spare} isn't on Magpie (runner.json hwt.spareWeekVia has no pool for it), so its week can't be spent through Magpie, and spare-week jobs don't run on a login directly.` };
  }
  const login = accounts.find((a) => a.id === via.login);
  if (!login) return { problem: `${via.login}, the login that spare-week jobs run through Magpie on, isn't on this runner.` };
  if (login.signedOut || login.planEnded) return { problem: `${via.login}, the login that spare-week jobs run through Magpie on, is signed out.`, transient: true };
  if (login.models === undefined) return { problem: `The model list of ${via.login} hasn't been read yet.`, transient: true, refresh: login.id };
  const model = poolModel(login, pool);
  if (!model) {
    return { problem: `Magpie's pool ${pool} isn't in ${via.login}'s model list yet (the list is read when the runner starts and when the model picker opens).`, transient: true, refresh: login.id };
  }
  return { route: { accountId: login.id, model, pool } };
}

// For the person, in the thread's first paragraph: where the agent runs, in plain words.
export function runsOn(route: Route, spare: string): string {
  return `on Magpie, in the pool ${route.pool}, which spends only ${spare}'s allowance`;
}

// For the agent: where this thread and its jobs run, and why not on the login itself.
export function viaLine(route: Route, spare: string): string {
  return `It runs through Magpie: this thread is on account "${route.accountId}", model "${route.model}", a pool of ${spare}'s allowance alone, so working out what to suggest and every job below spend this week and no other. Magpie gives it my instructions, memory, skills and Executor, which ${spare} has none of.`;
}

// For the agent: starting a job, in place of "account <login>".
export function startLine(route: Route, spare: string): string {
  return `account "${route.accountId}" and model "${route.model}" (so it spends ${spare}'s week through Magpie; never account "${spare}" itself, which has no Executor, instructions or memory; if that model can't be started, say so in one line and ask)`;
}
