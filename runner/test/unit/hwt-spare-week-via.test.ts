// hwt (Harry's fork): a spare-week job runs through Magpie's one-account pool for the login whose
// week it is, never on the raw login (runner/src/hwt/spare-week-via.ts, docs/hwt-spare-week.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/fakes.ts';
import { checkLine, onRoute, parseVia, readSpareWeekVia, routeFor, runsOn, spendableThroughPool, startLine, viaApplies, viaLine, type SpareWeekVia } from '../../src/hwt/spare-week-via.ts';
import type { Account } from '../../src/protocol.ts';

const VIA: SpareWeekVia = {
  login: 'magpie',
  pools: { 'claude-main': 'group/claude-harry-only', 'claude-1': 'group/claude-harry-only', 'claude-2': 'group/claude-team-only', 'claude-3': 'group/claude-info-only' },
};

function acct(id: string, extra: Partial<Account> = {}): Account {
  return { id, provider: 'claude', title: id, configDir: `/x/${id}`, ...extra };
}

// The login that talks to the hub, with the picker ids it lists.
function hub(ids: string[] | undefined, extra: Partial<Account> = {}): Account {
  return acct('magpie', { ...(ids ? { models: ids.map((id) => ({ id, model: id.replace(/\[1m\]$/, ''), title: id })) } : {}), ...extra });
}

test('runner.json hwt.spareWeekVia is read as written, trimmed, and a wrong one is kept as a problem, not dropped', () => {
  assert.equal(parseVia(undefined), undefined);
  assert.equal(parseVia(null), undefined);
  assert.deepEqual(parseVia({ login: ' magpie ', pools: { 'claude-1': ' group/claude-harry-only ' } }), { login: 'magpie', pools: { 'claude-1': 'group/claude-harry-only' } });
  // No pools at all is allowed: every login then says it isn't on Magpie.
  assert.deepEqual(parseVia({ login: 'magpie', pools: {} }), { login: 'magpie', pools: {} });
  for (const bad of ['magpie', ['magpie'], {}, { login: 'magpie' }, { pools: {} }, { login: '', pools: {} }, { login: 'magpie', pools: [] }, { login: 'magpie', pools: { 'claude-1': 3 } }, { login: 'magpie', pools: { 'claude-1': ' ' } }]) {
    const v = parseVia(bad);
    assert.ok(v?.problem, JSON.stringify(bad));
    assert.match(v!.problem!, /^runner\.json hwt\.spareWeekVia needs a "login"/);
    assert.deepEqual(v!.pools, {});
  }
});

test('it is read from runner.json each time, so changing it needs no restart', () => {
  const home = tmpDir('tb-via-');
  assert.equal(readSpareWeekVia(home), undefined);
  const write = (hwt: unknown) => fs.writeFileSync(path.join(home, 'runner.json'), JSON.stringify({ hwt }));
  write({ icons: {} });
  assert.equal(readSpareWeekVia(home), undefined);
  write({ spareWeekVia: { login: 'magpie', pools: { 'claude-1': 'group/claude-harry-only' } } });
  assert.deepEqual(readSpareWeekVia(home), { login: 'magpie', pools: { 'claude-1': 'group/claude-harry-only' } });
  write({ spareWeekVia: { login: 'magpie', pools: { 'claude-1': 'group/claude-info-only' } } });
  assert.equal(readSpareWeekVia(home)?.pools['claude-1'], 'group/claude-info-only');
  write({ spareWeekVia: 'magpie' });
  assert.match(readSpareWeekVia(home)?.problem ?? '', /needs a "login"/);
});

test('only a Claude login other than the via login goes through a pool', () => {
  assert.equal(viaApplies(VIA, acct('claude-4')), true);
  assert.equal(viaApplies(VIA, acct('magpie')), false);
  assert.equal(viaApplies(VIA, acct('codex-1', { provider: 'codex' })), false);
  // A runner.json that is wrong has no login, so every Claude login still gets its problem.
  assert.equal(viaApplies({ login: '', pools: {}, problem: 'x' }, acct('claude-1')), true);
});

test("a login's route is the via login on that login's pool, as the picker lists it", () => {
  const accounts = [acct('claude-1'), hub(['group/harry[1m]', 'group/claude-harry-only[1m]', 'group/claude-info-only[1m]'])];
  assert.deepEqual(routeFor(VIA, 'claude-1', accounts), { route: { accountId: 'magpie', model: 'group/claude-harry-only[1m]', pool: 'group/claude-harry-only' } });
  // claude-main and claude-1 are one allowance, so one pool.
  assert.deepEqual(routeFor(VIA, 'claude-main', accounts), routeFor(VIA, 'claude-1', accounts));
  assert.deepEqual(routeFor(VIA, 'claude-3', accounts), { route: { accountId: 'magpie', model: 'group/claude-info-only[1m]', pool: 'group/claude-info-only' } });
  // A pool with no million-token window is listed without the suffix; the suffixed one wins when both are.
  assert.equal((routeFor(VIA, 'claude-2', [hub(['group/claude-team-only'])]) as { route: { model: string } }).route.model, 'group/claude-team-only');
  assert.equal((routeFor(VIA, 'claude-2', [hub(['group/claude-team-only', 'group/claude-team-only[1m]'])]) as { route: { model: string } }).route.model, 'group/claude-team-only[1m]');
  // Never a lookalike: another pool whose id starts the same.
  assert.ok('problem' in routeFor(VIA, 'claude-2', [hub(['group/claude-team-only-copy[1m]'])]));
});

test("a login with no pool has no route, and it isn't one to try again: claude-4's plan isn't on the hub", () => {
  const out = routeFor(VIA, 'claude-4', [acct('claude-4'), hub(['group/claude-harry-only[1m]'])]);
  assert.ok('problem' in out);
  assert.match(out.problem, /^claude-4 isn't on Magpie \(runner\.json hwt\.spareWeekVia has no pool for it\), so its week can't be spent through Magpie, and spare-week jobs don't run on a login directly\.$/);
  assert.equal('transient' in out, false);
  // A runner.json that was wrong has no route for anyone.
  const bad = parseVia({ login: 'magpie' })!;
  const wrong = routeFor(bad, 'claude-1', [hub(['group/claude-harry-only[1m]'])]);
  assert.ok('problem' in wrong);
  assert.match(wrong.problem, /^runner\.json hwt\.spareWeekVia needs/);
  assert.equal('transient' in wrong, false);
});

test("a via login that is missing, signed out or hasn't listed its models yet is a problem to try again later, with the list read again when that's what is missing", () => {
  const missing = routeFor(VIA, 'claude-1', [acct('claude-1')]);
  assert.ok('problem' in missing);
  assert.match(missing.problem, /^magpie, the login that spare-week jobs run through Magpie on, isn't on this runner\.$/);
  assert.equal('transient' in missing, false);
  const out = routeFor(VIA, 'claude-1', [hub(['group/claude-harry-only[1m]'], { signedOut: true })]);
  assert.ok('problem' in out && out.transient === true && out.refresh === undefined);
  const unread = routeFor(VIA, 'claude-1', [hub(undefined)]);
  assert.ok('problem' in unread && unread.transient === true && unread.refresh === 'magpie');
  const absent = routeFor(VIA, 'claude-1', [hub(['group/harry[1m]'])]);
  assert.ok('problem' in absent && absent.transient === true && absent.refresh === 'magpie');
  assert.match(absent.problem, /^Magpie's pool group\/claude-harry-only isn't in magpie's model list yet/);
});

test('the words for the person and the agent say which login the pool spends, and never an email', () => {
  const route = { accountId: 'magpie', model: 'group/claude-harry-only[1m]', pool: 'group/claude-harry-only' };
  assert.equal(runsOn(route, 'claude-1'), "on Magpie, in the pool group/claude-harry-only, which spends only claude-1's allowance");
  assert.match(viaLine(route, 'claude-1'), /^It runs through Magpie: this thread is on account "magpie", model "group\/claude-harry-only\[1m\]", a pool of claude-1's allowance alone/);
  assert.match(startLine(route, 'claude-1'), /^account "magpie" and model "group\/claude-harry-only\[1m\]" \(so it spends claude-1's week through Magpie; never account "claude-1" itself/);
  for (const t of [runsOn(route, 'claude-1'), viaLine(route, 'claude-1'), startLine(route, 'claude-1')]) assert.doesNotMatch(t, /@/);
  // A thread that began elsewhere is told it isn't on Magpie, with its jobs still going there.
  const elsewhere = viaLine(route, 'claude-1', false);
  assert.match(elsewhere, /^This thread isn't on Magpie \(it began before that was set up, or was moved\), so it has no Executor, instructions or memory, but the jobs are: they run through Magpie on account "magpie", model "group\/claude-harry-only\[1m\]"/);
  assert.doesNotMatch(elsewhere, /It runs through Magpie|@/);
  // And each job is checked before and after it starts, against the model the thread really got.
  const check = checkLine(route);
  assert.match(check, /^Check each job as you start it\. Before the first, list_accounts must show "group\/claude-harry-only\[1m\]" among "magpie"'s models: if it doesn't, start none, say so and ask\./);
  assert.match(check, /if the model isn't exactly "group\/claude-harry-only\[1m\]", Threadbear swapped it and the job would spend another allowance, so interrupt_thread it at once and tell me\.$/);
  assert.doesNotMatch(check, /@/);
});

test("a model's own week can't be spent through a pool, and the Codex and Magpie logins aren't sent through one", () => {
  const weekly = { kind: 'weekly' as const };
  const model = { kind: 'weekly_model' as const };
  assert.equal(spendableThroughPool(VIA, acct('claude-2'), weekly), true);
  assert.equal(spendableThroughPool(VIA, acct('claude-2'), model), false);
  // A login with no pool is told so, whatever the window, so its model week doesn't count either.
  assert.equal(spendableThroughPool(VIA, acct('claude-4'), model), false);
  assert.equal(spendableThroughPool(VIA, acct('codex-1', { provider: 'codex' }), model), true);
  assert.equal(spendableThroughPool(VIA, acct('magpie'), model), true);
});

test("a thread is on its route only when its login and model are the route's, and one whose place isn't known counts as on it", () => {
  const route = { accountId: 'magpie', model: 'group/claude-team-only[1m]', pool: 'group/claude-team-only' };
  assert.equal(onRoute({ accountId: 'magpie', model: 'group/claude-team-only[1m]' }, route), true);
  assert.equal(onRoute(undefined, route), true);
  assert.equal(onRoute({ accountId: 'claude-2' }, route), false);
  assert.equal(onRoute({ accountId: 'magpie' }, route), false);
  assert.equal(onRoute({ accountId: 'magpie', model: 'group/harry[1m]' }, route), false);
  assert.equal(onRoute({ accountId: 'claude-2', model: 'group/claude-team-only[1m]' }, route), false);
});
