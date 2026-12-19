// hwt, 19 Dec 2026 review, finding 2: a follow-main build on our fork leaves
// the unit tests out (runner.json hwt.followMainChecks) only once the
// checkout typechecks; until then nothing ran, so a merge calling a method
// Mike deleted would have gone live on the cloud runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hwtSkipFollowChecks, typechecks } from '../../src/hwt/follow-checks.ts';
import { tmpDir } from '../helpers/tmp.ts';

function checkout(o: { runnerPkgs?: boolean; rootLock?: boolean } = {}): string {
  const root = tmpDir('follow-checks-');
  fs.mkdirSync(path.join(root, 'runner'), { recursive: true });
  if (o.runnerPkgs) {
    fs.mkdirSync(path.join(root, 'runner', 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(root, 'runner', 'node_modules', '.package-lock.json'), '{}');
  }
  if (o.rootLock) fs.writeFileSync(path.join(root, 'package-lock.json'), '{}');
  return root;
}
function home(cfg?: unknown): string {
  const dir = tmpDir('follow-home-');
  if (cfg !== undefined) fs.writeFileSync(path.join(dir, 'runner.json'), JSON.stringify(cfg));
  return dir;
}
// Records each step as "<args> in <folder>"; a step named in `fails` fails.
function steps(fails: string[] = []) {
  const ran: string[] = [];
  const run = async (_cmd: string, args: string[], cwd: string) => {
    const step = `${args.join(' ')} in ${path.basename(cwd)}`;
    ran.push(step);
    return !fails.includes(step);
  };
  return { ran, run };
}

test('the suite is left out only where runner.json asks, and only once the checkout typechecks', async () => {
  const root = checkout({ runnerPkgs: true });
  const s = steps();
  assert.equal(await hwtSkipFollowChecks(root, 'runner/', home(), s.run), false, 'no runner.json: everything runs, as upstream');
  assert.equal(await hwtSkipFollowChecks(root, 'runner/', home({ hwt: { followMainChecks: 'full' } }), s.run), false);
  assert.deepEqual(s.ran, []);
  assert.equal(await hwtSkipFollowChecks(root, 'runner/', home({ followOrigin: true }), s.run), true);
  assert.deepEqual(s.ran, ['run typecheck in runner']);
  const failing = steps(['run typecheck in runner']);
  assert.equal(await hwtSkipFollowChecks(root, 'runner/', home({}), failing.run), false, "a failed typecheck gets deploy.mjs's own checks");
});

test("the checkout's packages, and the repo's, go in first when missing", async () => {
  const root = checkout({ rootLock: true });
  const s = steps();
  assert.equal(await typechecks(root, 'runner/', s.run), true);
  assert.deepEqual(s.ran, ['ci --no-audit --no-fund in runner', `ci --no-audit --no-fund in ${path.basename(root)}`, 'run typecheck in runner']);
  const broken = steps(['ci --no-audit --no-fund in runner']);
  assert.equal(await typechecks(checkout(), 'runner/', broken.run), false);
  assert.deepEqual(broken.ran, ['ci --no-audit --no-fund in runner'], 'no typecheck without its packages');
});

const npm = path.join(path.dirname(process.execPath), 'npm');
test("the checkout's own typecheck script decides it", { skip: process.platform === 'win32' || !fs.existsSync(npm) }, async () => {
  const was = process.env.THREADBEAR_JOB_PRIORITY;
  process.env.THREADBEAR_JOB_PRIORITY = 'normal';
  try {
    for (const [code, ok] of [[0, true], [1, false]] as const) {
      const root = checkout({ runnerPkgs: true });
      fs.writeFileSync(path.join(root, 'runner', 'package.json'), JSON.stringify({ name: 'x', private: true, scripts: { typecheck: `node -e "process.exit(${code})"` } }));
      assert.equal(await typechecks(root, 'runner/'), ok);
    }
  } finally {
    if (was === undefined) delete process.env.THREADBEAR_JOB_PRIORITY;
    else process.env.THREADBEAR_JOB_PRIORITY = was;
  }
});
