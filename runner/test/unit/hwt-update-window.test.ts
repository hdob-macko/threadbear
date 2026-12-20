// hwt: runner.json hwt.updateWindow (src/hwt/update-window.ts) and the updater holding main for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers/fakes.ts';
import { nullLogger } from '../../src/log.ts';
import { RunnerUpdater, type UpdateDeps } from '../../src/update.ts';
import type { ReleaseJson } from '../../src/release.ts';
import { insideWindow, parseUpdateWindow, readUpdateWindow, untilOpen, UPDATE_NOW_MS, type UpdateWindow } from '../../src/hwt/update-window.ts';

function win(v: unknown): UpdateWindow {
  const s = parseUpdateWindow(v);
  assert.ok(s && 'window' in s, JSON.stringify(s));
  return s.window;
}

test('parseUpdateWindow: a string or an object, a time zone optional, mistakes said', () => {
  assert.equal(parseUpdateWindow(undefined), undefined);
  assert.deepEqual(win('22:00-07:00 Europe/London'), { from: 1320, to: 420, timeZone: 'Europe/London', label: '22:00-07:00 Europe/London' });
  assert.deepEqual(win({ from: '9:30', to: '17:00' }), { from: 570, to: 1020, label: '09:30-17:00' });
  for (const bad of ['22:00', '25:00-07:00', '22:00-22:00', { from: '22:00' }, 42, '22:00-07:00 Mars/Olympus']) {
    const s = parseUpdateWindow(bad);
    assert.ok(s && 'problem' in s, `${JSON.stringify(bad)} should be refused`);
  }
});

test('insideWindow and untilOpen: across midnight, in the window time zone', () => {
  const w = win('22:00-07:00 Europe/London');
  // 20 Dec is GMT, so London is UTC.
  assert.equal(insideWindow(w, Date.parse('2026-12-20T14:02:00Z')), false);
  assert.equal(insideWindow(w, Date.parse('2026-12-20T22:00:00Z')), true);
  assert.equal(insideWindow(w, Date.parse('2026-12-21T03:00:00Z')), true);
  assert.equal(insideWindow(w, Date.parse('2026-12-21T07:00:00Z')), false);
  assert.equal(untilOpen(w, Date.parse('2026-12-20T14:00:00Z')), 8 * 3600_000);
  assert.equal(untilOpen(w, Date.parse('2026-12-21T03:00:00Z')), 0);
  // Summer: London is UTC+1, so 21:30 UTC is 22:30 there.
  assert.equal(insideWindow(w, Date.parse('2026-07-01T21:30:00Z')), true);
  assert.equal(insideWindow(w, Date.parse('2026-07-01T20:30:00Z')), false);
  const day = win('09:00-17:00 UTC');
  assert.equal(insideWindow(day, Date.parse('2026-12-20T12:00:00Z')), true);
  assert.equal(insideWindow(day, Date.parse('2026-12-20T18:00:00Z')), false);
});

test('readUpdateWindow: from runner.json hwt.updateWindow; no file is no window', () => {
  const home = tmpDir('tb-hwt-window-');
  assert.equal(readUpdateWindow(home), undefined);
  fs.writeFileSync(path.join(home, 'runner.json'), JSON.stringify({ hwt: { updateWindow: '22:00-07:00 Europe/London' } }));
  const s = readUpdateWindow(home);
  assert.ok(s && 'window' in s);
  assert.equal(s.window.label, '22:00-07:00 Europe/London');
  fs.writeFileSync(path.join(home, 'runner.json'), '{ not json');
  assert.equal(readUpdateWindow(home), undefined);
});

function harness(at: string, setting: unknown, extra: Partial<UpdateDeps> = {}) {
  const home = tmpDir('tb-hwt-window-home-');
  const checkout = tmpDir('tb-hwt-window-checkout-');
  fs.mkdirSync(path.join(checkout, '.git'));
  fs.mkdirSync(path.join(home, 'runner', 'releases', 'r1'), { recursive: true });
  fs.symlinkSync(path.join('releases', 'r1'), path.join(home, 'runner', 'current'));
  fs.writeFileSync(path.join(home, 'runner', 'state.json'), JSON.stringify({ current: 'r1', previous: null, lastGood: 'r1', boots: [] }));
  const release: ReleaseJson = { id: 'r1', commit: 'c1', dirty: false, builtAt: '2026-12-20T00:00:00Z', node: '24', checkout, prefix: 'runner/', tree: 'a+b+c+d' };
  // Time moves only when a test says: no timer (updateNow's look soon, the
  // next check) runs a check of its own between a test's steps.
  const clock = {
    t: Date.parse(at),
    now() {
      return this.t;
    },
    setTimeout: () => ({ cancel() {} }),
    advance(ms: number) {
      this.t += ms;
    },
  };
  const h = {
    clock,
    deploys: 0,
    backend: 0,
    restarts: [] as string[],
    pending: undefined as { release: string } | undefined,
    main: { commit: 'c2', short: 'c2', subject: 'Steering', tree: 'x+b+c+d' },
  };
  const u = new RunnerUpdater({
    home,
    release,
    enabled: true,
    clock: h.clock,
    log: nullLogger,
    notice: () => {},
    restart: (p) => {
      h.restarts.push(p.release);
      h.pending = { release: p.release };
      return { scheduled: true, waitingFor: [] };
    },
    pendingRestart: () => h.pending,
    env: {},
    machineTrouble: () => undefined,
    sync: async () => h.main,
    deployBackend: async () => {
      h.backend++;
      return { ok: true };
    },
    deploy: async () => {
      h.deploys++;
      fs.mkdirSync(path.join(home, 'runner', 'releases', 'r2'), { recursive: true });
      fs.unlinkSync(path.join(home, 'runner', 'current'));
      fs.symlinkSync(path.join('releases', 'r2'), path.join(home, 'runner', 'current'));
      return { ok: true, id: 'r2' };
    },
    updateWindow: () => parseUpdateWindow(setting),
    ...extra,
  });
  return { u, h, home };
}

test('outside the window main is held (no backend deploy, no build); inside it, built as before', async () => {
  const t = harness('2026-12-20T14:02:00Z', '22:00-07:00 Europe/London');
  const d = await t.u.check();
  assert.deepEqual(d, { action: 'nothing', why: 'waiting for the update window' });
  assert.equal(t.h.deploys, 0);
  assert.equal(t.h.backend, 0);
  const s = t.u.status();
  assert.equal(s.state, 'idle');
  assert.equal(s.waitingForWindow, '22:00-07:00 Europe/London');
  assert.equal(s.windowOpensAt, '2026-12-20T22:00:00.000Z');
  assert.match(s.reason ?? '', /waiting for the update window .* tb updates now/);
  // The window opens: built and switched as any update is.
  t.h.clock.advance(8 * 3600_000);
  assert.deepEqual(await t.u.check(), { action: 'build' });
  assert.equal(t.h.deploys, 1);
  assert.deepEqual(t.h.restarts, ['r2']);
  const after = t.u.status();
  assert.equal(after.state, 'waiting');
  assert.equal(after.waitingForWindow, undefined);
  assert.equal(after.reason, undefined);
});

test('up to date outside the window: nothing held, nothing said about the window', async () => {
  const t = harness('2026-12-20T14:02:00Z', '22:00-07:00 Europe/London');
  t.h.main.tree = 'a+b+c+d';
  assert.equal((await t.u.check())?.action, 'nothing');
  assert.equal(t.u.status().waitingForWindow, undefined);
  assert.doesNotMatch(t.u.status().reason ?? '', /update window/);
});

test('tb updates now builds past the window, once', async () => {
  const t = harness('2026-12-20T14:02:00Z', '22:00-07:00 Europe/London');
  await t.u.check();
  assert.equal(t.h.deploys, 0);
  t.u.updateNow();
  assert.deepEqual(await t.u.check(), { action: 'build' });
  assert.equal(t.h.deploys, 1);
  // Spent on that build: asking for the restart takes it back.
  assert.equal((t.u as unknown as { forceUntil?: number }).forceUntil, undefined);
});

test('tb updates now lapses after an hour with nothing built', async () => {
  for (const [after, built] of [[UPDATE_NOW_MS - 60_000, true], [UPDATE_NOW_MS, false]] as const) {
    const t = harness('2026-12-20T14:02:00Z', '22:00-07:00 Europe/London');
    t.h.main.tree = 'a+b+c+d';
    await t.u.check(); // following main, so updateNow takes
    t.u.updateNow();
    assert.notEqual((t.u as unknown as { forceUntil?: number }).forceUntil, undefined);
    assert.equal((await t.u.check())?.action, 'nothing', 'nothing to build yet');
    t.h.clock.advance(after);
    t.h.main.tree = 'x+b+c+d';
    assert.equal((await t.u.check())?.action, built ? 'build' : 'nothing', `after ${after} ms`);
    assert.equal(t.h.deploys, built ? 1 : 0);
  }
});

test('a failed urgent build spends tb updates now, and the next main waits, not failed with the old error', async () => {
  const t = harness('2026-12-20T14:02:00Z', '22:00-07:00 Europe/London', { deploy: async () => ({ ok: false, error: 'boom' }) });
  await t.u.check();
  t.u.updateNow();
  assert.deepEqual(await t.u.check(), { action: 'build' });
  assert.equal(t.u.status().state, 'failed');
  assert.equal((t.u as unknown as { forceUntil?: number }).forceUntil, undefined);
  t.h.clock.advance(15 * 60_000);
  t.h.main = { commit: 'c3', short: 'c3', subject: 'Fixed', tree: 'y+b+c+d' };
  assert.deepEqual(await t.u.check(), { action: 'nothing', why: 'waiting for the update window' });
  const s = t.u.status();
  assert.equal(s.state, 'idle');
  assert.equal(s.waitingForWindow, '22:00-07:00 Europe/London');
  assert.match(s.reason ?? '', /main at c3/);
});

test('a backend left half-deployed is put right outside the window, as before', async () => {
  const t = harness('2026-12-20T07:03:00Z', '22:00-07:00 Europe/London');
  fs.writeFileSync(path.join(t.home, 'backend.json'), JSON.stringify({ stepping: { at: 'c1' } }));
  assert.deepEqual(await t.u.check(), { action: 'build' });
  assert.equal(t.h.backend, 1);
});

test('untilOpen counts real time across a clock change', () => {
  const w = win('03:00-07:00 Europe/London');
  // 29 Mar 2026: London goes from 01:00 GMT to 02:00 BST, so its 03:00 is 02:00 UTC.
  assert.equal(untilOpen(w, Date.parse('2026-03-29T00:00:00Z')), 2 * 3600_000);
  // 25 Oct 2026: back from 02:00 BST to 01:00 GMT, so its 03:00 is 03:00 UTC.
  assert.equal(untilOpen(w, Date.parse('2026-10-24T23:00:00Z')), 4 * 3600_000);
});

test('a setting that cannot be read holds nothing and says why', async () => {
  const t = harness('2026-12-20T14:02:00Z', '22:00-07:00 Mars/Olympus');
  assert.deepEqual(await t.u.check(), { action: 'build' });
  assert.match(t.u.status().windowProblem ?? '', /time zone/);
});

test("a followOrigin runner waiting for the window isn't said to be behind GitHub's main", async () => {
  const at = '2026-12-20T14:02:00Z';
  const t = harness(at, '22:00-07:00 Europe/London', {
    followsOrigin: () => true,
    fetchOrigin: async () => ({ ref: 'refs/remotes/origin/main' }),
    // main has had something this runner hasn't since 08:00.
    oldestMissing: async () => Date.parse('2026-12-20T08:00:00Z'),
  });
  assert.deepEqual(await t.u.check(), { action: 'nothing', why: 'waiting for the update window' });
  assert.equal(t.u.status().followProblem, undefined);
});
