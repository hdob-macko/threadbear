// hwt: what the runner does when a `ps` it started never answers (src/hwt/ps-limit.ts, and why in
// docs/hwt-ps-limit.md). The stand-in is a real process that says nothing and takes no notice of SIGTERM, so
// each limit and each kill is real. Without a limit it answers after STUCK_S seconds, which fails the
// test's time rather than hanging it.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import cp, { type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import type { SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { Peers, writeDrainInfo, type PeersDeps } from '../../src/handover.ts';
import { forgetHoldOff, HOLD_OFF_MS, LOOK_LIMIT_MS, lookFailed, lookLimit, psText, TABLE_LIMIT_MS } from '../../src/hwt/ps-limit.ts';
import { acquireLock, isLockHeld } from '../../src/lock.ts';
import { nullLogger } from '../../src/log.ts';
import { threadOfSocket, UnresolvedPeer } from '../../src/peer.ts';
import { descendantStartedSince, groupAlive, groupSpawner, killGroup, pidExists, processInfo, processLook, ProcessRegistry } from '../../src/proc.ts';
import { runnerStartingOrDraining } from '../../src/tb-connect.ts';
import { launchAgentBehind } from '../../src/update.ts';
import { PATIENCE_MS } from '../helpers/patience.ts';
import { skipOnWindows } from '../helpers/platform.ts';
import { tmpDir } from '../helpers/tmp.ts';

const NOT_WINDOWS = skipOnWindows('Windows has no ps');
const STUCK_S = 90;
const HELD_UP_MS = 45_000; // well past any limit here on a busy Mac, and well short of STUCK_S
const stuckPs = path.join(tmpDir(), 'ps');
const stuckPids = `${stuckPs}.pids`;
fs.writeFileSync(stuckPs, `#!/bin/sh\ntrap '' TERM\necho $$ >>'${stuckPids}'\nexec sleep ${STUCK_S}\n`, { mode: 0o755 });
// The stand-ins a test has started: `ps` itself, or under the shell a look at one process runs it with.
const standIns = () => (fs.existsSync(stuckPids) ? fs.readFileSync(stuckPids, 'utf8').trim().split('\n').map(Number) : []);

// Which ps hang: 'table' the whole process table's, 'one' one process's.
let hung: 'none' | 'table' | 'one' = 'none';
const limits: unknown[] = []; // what each hung ps was given
const started: ChildProcess[] = [];
// The limit the code gave, shortened so a test doesn't sit it out. None stays none.
type Opts = { timeout?: number; [k: string]: unknown };
const short = (opts: Opts) => (limits.push(opts.timeout), opts.timeout ? { ...opts, timeout: Math.min(opts.timeout, 200) } : opts);
type Done = (err: Error | null, stdout: string) => void;
type Stand = { execFile: (file: string, args: string[], opts: Opts, done: Done) => unknown; execFileSync: (file: string, args: string[], opts: Opts) => unknown };
const now = () => ({ execFile: cp.execFile, execFileSync: cp.execFileSync }) as unknown as Stand;
const real = now();
function swap(stand: Partial<Stand>): void {
  Object.assign(cp, stand);
  syncBuiltinESMExports();
}
swap({
  execFile: (file, args, opts, done) => {
    if (file !== '/bin/ps' || hung !== 'table') return real.execFile(file, args, opts, done);
    const child = real.execFile(stuckPs, [], short(opts), done) as ChildProcess;
    started.push(child);
    return child;
  },
  // With ps itself in its command, or (as it was) as the program.
  execFileSync: (file, args, opts) =>
    hung === 'one' && [file, ...args].some((a) => a.includes('/bin/ps'))
      ? real.execFileSync(file.replace('/bin/ps', stuckPs), args.map((a) => a.replace('/bin/ps', stuckPs)), short(opts))
      : real.execFileSync(file, args, opts),
});

const toEnd: number[] = [];
const answering = () => {
  hung = 'none';
  forgetHoldOff();
};
afterEach(() => {
  answering();
  limits.length = 0;
  for (const pid of toEnd.splice(0)) killGroup(pid, 'SIGKILL');
  for (const pid of standIns()) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // gone
    }
  }
  fs.rmSync(stuckPids, { force: true });
});

async function until(what: string, fn: () => boolean): Promise<void> {
  const end = Date.now() + PATIENCE_MS;
  while (!fn()) {
    assert.ok(Date.now() < end, what);
    await new Promise((r) => setTimeout(r, 25));
  }
}

// How long something took, which a ps with no limit makes STUCK_S.
async function soon<T>(what: () => T | Promise<T>): Promise<T> {
  const t0 = Date.now();
  const out = await what();
  assert.ok(Date.now() - t0 < HELD_UP_MS, `it waited ${Date.now() - t0} ms for a ps that never answers`);
  return out;
}

// A process in a group of its own.
function group(): number {
  const c = cp.spawn('/bin/sleep', ['3600'], { detached: true, stdio: 'ignore' });
  c.unref();
  toEnd.push(c.pid!);
  return c.pid!;
}

const saved = (run: string, name = 'children.json') => JSON.parse(fs.readFileSync(path.join(run, name), 'utf8')) as { pid: number; lstart?: string; started?: string; unread?: true; groups: { pgid: number; lstart: string; started?: string; unread?: true }[] }[];

// A stand-in CLI that runs a tool command, in a group of its own, for each line it's sent.
async function cliWithTool(run: string) {
  const reg = new ProcessRegistry(run, nullLogger);
  const script = "process.stdin.on('data', () => { const c = require('node:child_process').spawn('/bin/sleep', ['3600'], { detached: true, stdio: 'ignore' }); console.log(c.pid); });";
  const cli = groupSpawner(reg, nullLogger, () => {}, 'thread-1')({ command: process.execPath, args: ['-e', script], cwd: run, env: process.env, signal: new AbortController().signal } as SpawnOptions) as unknown as ChildProcess;
  toEnd.push(cli.pid!);
  const tool = async () => {
    const said = new Promise<number>((r) => cli.stdout!.once('data', (d) => r(Number(String(d).trim()))));
    cli.stdin!.write('go\n');
    const pid = await said;
    toEnd.push(pid);
    return pid;
  };
  return { reg, cli, tool };
}

test('a scan whose ps hangs gives up, forgets nothing it knew, and the next one works', NOT_WINDOWS, async () => {
  const { reg, cli, tool } = await cliWithTool(tmpDir());
  const first = await tool();
  await reg.scan();
  assert.deepEqual(reg.groupsOf(cli.pid!), [first]);
  const second = await tool();
  hung = 'table';
  await soon(() => reg.scan());
  assert.deepEqual(limits, [TABLE_LIMIT_MS]);
  assert.deepEqual(reg.groupsOf(cli.pid!), [first], 'a scan that failed says nothing about what is running');
  await until('the ps it gave up on is stopped', () => !pidExists(started.at(-1)!.pid!));
  answering();
  await reg.scan();
  assert.deepEqual(reg.groupsOf(cli.pid!).sort(), [first, second].sort());
});

test("starts ps didn't give are read at the next scan: a CLI's own, and a tool command's", NOT_WINDOWS, async () => {
  const run = tmpDir();
  hung = 'one';
  const { reg, cli, tool } = await soon(() => cliWithTool(run));
  const pid = await tool();
  await soon(() => reg.scan());
  assert.deepEqual([saved(run)[0]!.unread, saved(run)[0]!.lstart], [true, undefined]);
  assert.deepEqual(saved(run)[0]!.groups, [{ pgid: pid, lstart: '', unread: true }]);
  answering();
  await reg.scan();
  const { pgid: _, command: _c, ...cliStart } = processInfo(cli.pid!)!;
  const { command: _t, ...toolStart } = processInfo(pid)!;
  const [entry] = saved(run);
  assert.deepEqual({ lstart: entry!.lstart, started: entry!.started }, cliStart);
  assert.equal(entry!.unread, undefined);
  assert.deepEqual(entry!.groups, [toolStart]);
});

test("ps not answering holds the runner up once, not for every process looked at, and isn't taken for their being gone", NOT_WINDOWS, async () => {
  const pid = group();
  const gone = cp.spawn('/usr/bin/true', { stdio: 'ignore' });
  await new Promise((r) => gone.once('exit', r));
  hung = 'one';
  await soon(() => {
    for (let i = 0; i < 100; i++) assert.equal(processLook(pid), 'unsure');
  });
  assert.equal(limits.length, 1, 'only the first waited for ps');
  assert.ok((limits[0] as number) > 0 && (limits[0] as number) <= LOOK_LIMIT_MS);
  assert.equal(processLook(gone.pid!), null, 'a pid nothing has needs no ps');
  answering();
  assert.equal((processLook(pid) as { pgid: number }).pgid, pid);
});

test("a look is over at its limit, whether or not its ps is", NOT_WINDOWS, async () => {
  const pid = group();
  hung = 'one';
  assert.equal(await soon(() => processLook(pid)), 'unsure');
  // macOS keeps a ps it has told to wait, killed or not, and node waits for what it started.
  assert.ok(pidExists(standIns().at(-1)!), "the runner didn't wait for it to go");
});

test("a process ps goes on not answering for is asked about less and less, and the others soon again", () => {
  const [stuck, other] = [4_000_011, 4_000_012];
  let now = 1000;
  const waits: number[] = [];
  for (let i = 0; i < 6; i++) {
    const from = now;
    assert.equal(lookFailed(stuck, { code: 'ETIMEDOUT' }, now), 'unsure');
    while (!lookLimit(stuck, now)) now += 1000;
    waits.push((now - from) / 1000);
  }
  assert.deepEqual(waits, [5, 10, 20, 40, 60, 60]);
  lookFailed(stuck, { code: 'ETIMEDOUT' }, now);
  assert.deepEqual([lookLimit(other, now + HOLD_OFF_MS - 1), lookLimit(other, now + HOLD_OFF_MS)], [0, LOOK_LIMIT_MS]);
  // Once it has answered, if only to say there's no such process, it starts again from the first wait.
  assert.equal(lookFailed(stuck, { status: 1, stdout: '' }, now), null);
  assert.equal(lookLimit(stuck, now + HOLD_OFF_MS), LOOK_LIMIT_MS);
});

test("a crashed CLI's tool command isn't stopped on a ps that didn't answer, and is once it does", NOT_WINDOWS, async () => {
  const run = tmpDir();
  const { reg, cli, tool } = await cliWithTool(run);
  const pid = await tool();
  await reg.scan();
  hung = 'one';
  process.kill(cli.pid!, 'SIGKILL');
  await until('the CLI is seen to exit', () => reg.pids().length === 0);
  assert.equal(groupAlive(pid), true, "its number may be another's by now");
  assert.deepEqual(saved(run).map((e) => [e.pid, e.groups.map((g) => g.pgid)]), [[0, [pid]]], "kept, for the next start if this runner stops too");
  reg.settleHeld();
  assert.equal(groupAlive(pid), true);
  answering();
  reg.settleHeld();
  await until('stopped once ps has said it is still that group', () => !groupAlive(pid));
  assert.deepEqual(saved(run), []);
});

test("the startup sweep neither stops nor forgets what ps doesn't answer for", NOT_WINDOWS, async () => {
  const run = tmpDir();
  const ours = group();
  const recycled = group();
  const { command, ...start } = processInfo(ours)!;
  const entry = (pid: number, rest: object) => ({ pid, command, startedAt: new Date().toISOString(), groups: [], ...rest });
  fs.writeFileSync(path.join(run, 'children.json'), JSON.stringify([entry(ours, start), entry(recycled, { lstart: 'Mon Jan 1 00:00:00 2001', started: 'utc:978307200' })]));
  hung = 'one';
  const first = new ProcessRegistry(run, nullLogger);
  assert.equal(await soon(() => first.sweepOrphans(300, 0)), 0);
  assert.deepEqual([groupAlive(ours), groupAlive(recycled)], [true, true]);
  // The next runner's, ps answering again.
  answering();
  assert.equal(await new ProcessRegistry(run, nullLogger).sweepOrphans(300, 0), 1);
  assert.deepEqual([groupAlive(ours), groupAlive(recycled)], [false, true], "the one that's still the recorded one, and only that");
  assert.deepEqual(saved(run), []);
});

test("a finished draining runner's groups that couldn't be placed are left to the next start", NOT_WINDOWS, async () => {
  const run = tmpDir();
  const pid = group();
  const { command, ...start } = processInfo(pid)!;
  fs.writeFileSync(path.join(run, 'children-77.json'), JSON.stringify([{ pid, command, startedAt: new Date().toISOString(), ...start, groups: [] }]));
  hung = 'one';
  const theirs = new ProcessRegistry(run, nullLogger, 'children-77.json');
  assert.equal(await soon(() => theirs.sweepOrphans(300, 0)), 0);
  assert.equal(theirs.removeFile(), true);
  assert.equal(groupAlive(pid), true);
  answering();
  assert.equal(await new ProcessRegistry(run, nullLogger).sweepOrphans(300, 0), 1);
  assert.equal(groupAlive(pid), false);
  assert.deepEqual(fs.readdirSync(run), ['children.json'], 'and nothing is left to read again');
});

test("a dead draining runner's groups that couldn't be placed are stopped by the runner that swept it", NOT_WINDOWS, async () => {
  const run = tmpDir();
  const pid = group();
  const { command, ...start } = processInfo(pid)!;
  fs.writeFileSync(path.join(run, 'children-78.json'), JSON.stringify([{ pid, command, startedAt: new Date().toISOString(), ...start, groups: [] }]));
  const mine = new ProcessRegistry(run, nullLogger);
  const theirs = new ProcessRegistry(run, nullLogger, 'children-78.json');
  hung = 'one';
  await soon(() => theirs.sweepOrphans(300, 0));
  // As main.ts does.
  mine.takeHeld(theirs);
  theirs.removeFile();
  theirs.settleHeld();
  assert.deepEqual(fs.readdirSync(run), ['children.json'], 'its list is gone and stays gone');
  answering();
  mine.settleHeld();
  await until('stopped once ps answers', () => !groupAlive(pid));
  assert.deepEqual(saved(run), []);
});

test("a machine with no ps takes a pid it can't look up for gone, as it always did", NOT_WINDOWS, () => {
  const before = now();
  swap({ execFileSync: (file, args, opts) => real.execFileSync(file, args.map((a) => a.replace('/bin/ps', '/nowhere/ps')), opts) });
  try {
    assert.equal(processLook(process.pid), null);
  } finally {
    swap(before);
  }
});

test("a connection from a noted group isn't placed, as a thread's or as nobody's, while ps can't say whose it is now", NOT_WINDOWS, async () => {
  const { reg, tool } = await cliWithTool(tmpDir());
  const pid = await tool();
  await reg.scan();
  assert.equal(reg.threadOfGroup(pid), 'thread-1');
  hung = 'one';
  const sock = { remoteAddress: '127.0.0.1', remotePort: 1, localAddress: '127.0.0.1', localPort: 2 };
  const from = (ppid: number) => threadOfSocket(sock, { registry: reg, known: () => true, log: nullLogger, platform: 'darwin', lsof: async () => [4242], table: async () => [{ pid: 4242, ppid, pgid: pid }] });
  await assert.rejects(soon(() => from(1)), /ps didn't say whether process group/);
  answering();
  assert.deepEqual(await from(1), { kind: 'thread', threadId: 'thread-1' });
});

test("a lookup that gives up on ps stops it", NOT_WINDOWS, async () => {
  hung = 'table';
  const sock = { remoteAddress: '127.0.0.1', remotePort: 1, localAddress: '127.0.0.1', localPort: 2 };
  const deps = { registry: { threadOfPid: () => undefined }, known: () => true, log: nullLogger, platform: 'darwin' as const, lsof: async () => [4242], lookupMs: 150 };
  await assert.rejects(soon(() => threadOfSocket(sock, deps)), (e) => e instanceof UnresolvedPeer);
  assert.deepEqual(limits, [150]);
  await until('its ps has gone too', () => !pidExists(started.at(-1)!.pid!));
});

test("a live runner keeps its lock while ps doesn't answer, and one that has gone doesn't", NOT_WINDOWS, async () => {
  const run = tmpDir();
  const pid = group();
  const { command: _, pgid: _p, ...start } = processInfo(pid)!;
  fs.writeFileSync(path.join(run, 'runner.pid'), JSON.stringify({ pid, ...start }));
  hung = 'one';
  assert.deepEqual(await soon(() => acquireLock(run)), { heldBy: pid });
  assert.equal(isLockHeld(run), true);
  killGroup(pid, 'SIGKILL');
  await until('the holder has gone', () => !pidExists(pid));
  const mine = acquireLock(run);
  assert.ok('release' in mine);
  mine.release();
});

test("a draining runner ps can't describe is neither swept nor signalled, and is taken in once ps answers", NOT_WINDOWS, async () => {
  const home = tmpDir();
  fs.mkdirSync(path.join(home, 'run'));
  const pid = group(); // not a runner, which only ps can say
  const did: string[] = [];
  const said: string[] = [];
  let closed!: () => void;
  const make = (connect: PeersDeps['connect']) => new Peers({
    home, token: 't', log: { ...nullLogger, error: (m) => void said.push(m) }, connect, connectWaitMs: 100, attemptMs: 50, goneWaitMs: 50, killWaitMs: 50, sigkillWaitMs: 50, retryWaitMs: 50,
    sweep: async (p) => void did.push(`sweep ${p}`), kill: (p, sig) => void did.push(`${sig} ${p}`),
    runner: { adopt: (id: string) => void did.push(`adopt ${id}`), publish: () => {}, waitedOnDeleted: () => {} } as unknown as PeersDeps['runner'],
  });
  writeDrainInfo(home, { pid, port: 1, version: 'old', since: new Date().toISOString(), threads: ['t'] });
  hung = 'one';
  assert.equal(runnerStartingOrDraining(home), true);
  // As this runner starts: not reached, and not taken for gone.
  await assert.rejects(soon(() => make(async () => { throw new Error('busy'); }).connectAll()), /still alive but could not be reached/);
  // Connected, then gone quiet.
  const answers: Record<string, object> = { 'drain.hello': { threads: ['t'] }, 'threads.list': { threads: [{ id: 't', title: 'T', lastActivityAt: '' }] } };
  const peers = make(async () => ({
    call: async (method: string) => answers[method] ?? {},
    onNotification: () => () => {}, waitClosed: () => new Promise<void>((r) => (closed = r)), close: () => {},
  }) as unknown as Awaited<ReturnType<NonNullable<PeersDeps['connect']>>>);
  await peers.connectAll();
  peers.startAdopting();
  closed();
  await until('it waits for that runner to go', () => said.some((m) => /waiting for it to exit before taking its threads/.test(m)));
  assert.deepEqual(did, []);
  answering();
  await until('taken in once ps has said it is gone', () => did.length === 2);
  assert.deepEqual(did, [`sweep ${pid}`, 'adopt t']);
  peers.close();
});

test("ps not answering isn't a LaunchAgent that runs node", NOT_WINDOWS, async () => {
  const main = tmpDir();
  fs.mkdirSync(path.join(main, 'launcher'));
  for (const f of ['main.swift', 'Info.plist', 'build-launcher.sh']) fs.writeFileSync(path.join(main, 'launcher', f), f);
  hung = 'one';
  assert.equal(await soon(() => launchAgentBehind(main, tmpDir(), { THREADBEAR_SUPERVISED: '1' }, undefined, 'darwin')), undefined);
  assert.equal(limits.length, 1);
});

test("a ps that doesn't go when it's killed is let go of, and no more than three are left at once", NOT_WINDOWS, async () => {
  const before = now();
  const went: (() => void)[] = [];
  let letGo = 0;
  swap({
    execFile: (_file, _args, _opts, done) => {
      went.push(() => done(Object.assign(new Error('killed'), { killed: true }), ''));
      return { stdout: { destroy() {} }, stderr: { destroy() {} }, unref: () => letGo++ };
    },
  });
  const list = () => psText(['-axo', 'pid='], 20);
  try {
    await soon(() => Promise.all([1, 2, 3].map(() => assert.rejects(list(), /didn't stop when told to/))));
    assert.deepEqual([letGo, went.length], [3, 3]);
    await assert.rejects(list(), /3 ps that were stopped earlier haven't gone yet/);
    assert.equal(went.length, 3, 'another would only wait for what they wait for');
    went[0]!();
    await assert.rejects(soon(list), /didn't stop when told to/);
    assert.equal(went.length, 4);
  } finally {
    for (const done of went.slice(1)) done();
    swap(before);
  }
});

test("a process table that doesn't come leaves the agent's shell 'maybe' still busy", NOT_WINDOWS, async () => {
  hung = 'table';
  assert.equal(await soon(() => descendantStartedSince(process.pid, Date.now())), undefined);
});
