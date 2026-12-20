// hwt: perf-lock.pl and perf-children.pl start a command in their own process with no second thread there.
// Loading perl's Cwd (File::Path, File::Spec, File::Temp and FindBin all do) leaves one on a Mac, which gets
// no turn while the Mac's busy; the command can't start till it has ended, and no `ps -ax` on the Mac
// answers meanwhile: up to four minutes of both in a full run of these tests (docs/hwt-ps-limit.md).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { born, helper, host, readPid, root, until } from '../helpers/perf-lock-harness.ts';

const children = path.join(root, 'scripts/perf-children.pl');
const posix = { skip: process.platform === 'win32' ? 'perf-lock runs on macOS and Linux' : false };

// A Cwd that says so and stops, found before perl's own.
function noCwd(home: string): { PERL5LIB: string } {
  const lib = path.join(home, 'perl5');
  fs.mkdirSync(lib);
  fs.writeFileSync(path.join(lib, 'Cwd.pm'), "die \"Cwd was loaded\\n\";\n");
  return { PERL5LIB: lib };
}

// What --reap sets up for --child, with this test as the run's guardian: the child's anchor ends once it has.
function registry(home: string): string {
  const dir = path.join(home, 'registry');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'state'), `${process.pid}\n${born(process.pid)}\n`);
  return dir;
}

test('a registered child starts its command without loading Cwd', posix, async (t) => {
  const h = host(t);
  const dir = registry(h.home);
  const child = spawn('perl', [children, '--child', dir, 'sh', '-c', 'echo started'], { env: { ...h.env, ...noCwd(h.home) }, detached: true });
  let output = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { output += d; });
  const code = await new Promise((r) => child.on('close', r));
  assert.deepEqual([output, code], ['started\n', 0]);
  assert.ok(fs.existsSync(path.join(dir, String(child.pid))), 'registered');
  assert.ok(fs.existsSync(path.join(dir, `anchor-${child.pid}`)) || fs.existsSync(path.join(dir, `retired-${child.pid}`)), 'with its anchor');
});

test('a run inside another starts its command without loading Cwd', posix, async (t) => {
  const h = host(t);
  const lib = noCwd(h.home);
  const holder = `${os.hostname()}:${process.pid}:${h.home}`;
  for (const [args, env] of [[['-'], { THREADBEAR_PERF_LOCK_OWNER: holder }], [['--build', '-'], { THREADBEAR_PERF_LOCK_SHARED: holder }]] as const) {
    const r = spawnSync('perl', [helper, ...args, 'sh', '-c', 'echo started'], { env: { ...h.env, ...lib, ...env }, encoding: 'utf8' });
    assert.deepEqual([r.stdout + r.stderr, r.status], ['started\n', 0], args.join(' '));
  }
});

// How many threads a process has been seen to have, over a second.
async function mostThreads(pid: number): Promise<number> {
  let most = 0;
  for (const end = Date.now() + 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    most = Math.max(most, spawnSync('/bin/ps', ['-M', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim().split('\n').length - 1);
  }
  return most;
}

test('a registered child has one thread when it comes to register', { skip: process.platform === 'darwin' ? false : 'macOS starts the thread' }, async (t) => {
  const h = host(t);
  const dir = registry(h.home);
  // perl saying it's ready, then waiting. With Cwd loaded, the thread this is about.
  const start = (code: string) => {
    const file = path.join(h.home, `pid-${code.length}`);
    const p = spawn('perl', ['-e', `${code}; open(my $f, '>', $ARGV[0]); print {$f} $$; close $f; sleep 1 while kill(0, ${process.pid})`, file, path.join(dir, 'state')], { stdio: 'ignore' });
    t.after(() => p.kill('SIGKILL'));
    return until(() => readPid(file) > 1, 'perl did not start').then(() => p.pid!);
  };
  if ((await mostThreads(await start('require Cwd'))) < 2) return t.skip("this macOS starts no thread for Cwd's lookup");
  await start('use Fcntl ":flock"; open(my $s, "<", $ARGV[1]); flock($s, LOCK_EX) or die');
  const child = spawn('perl', [children, '--child', dir, 'true'], { env: h.env, detached: true, stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  const held = () => spawnSync('/usr/sbin/lsof', ['-p', String(child.pid), '-Fn'], { encoding: 'utf8' }).stdout.includes('registry/state');
  await until(held, 'the child did not come to the registration lock');
  assert.equal(await mostThreads(child.pid!), 1);
});
