// hwt (Harry, 28 Nov 2026): follow-main builds on our fork leave out the upstream unit tests by default.
// The full suite took 25+ minutes per push on the MacBook, hung, and flaked on harry-core (schedules.test.ts),
// which then started an auto "fix the update" thread. Set runner.json `hwt.followMainChecks: "full"` to run
// the suite again. With no readable runner.json (a fresh home, or upstream's own update tests) everything
// runs, as upstream does.
//
// The typecheck still runs (19 Dec 2026 review, finding 2: until then nothing did, so a build that only
// typechecks wrong, like a merge that calls a method Mike deleted, went live on any runner following
// GitHub's main). It runs here, in the checkout, before the build. If it fails, or can't run, the build
// gets deploy.mjs's own checks, which fail on the same error and report it as any failed check does.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { inBackground } from '../background.ts';

// The whole typecheck, packages included, as deploy.mjs's checks would.
const TYPECHECK_MS = 20 * 60_000;

type Run = (cmd: string, args: string[], cwd: string) => Promise<boolean>;

function hwtWantsSuiteLeftOut(home: string): boolean {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'runner.json'), 'utf8'));
    return cfg?.hwt?.followMainChecks !== 'full';
  } catch {
    return false;
  }
}

/**
 * Whether the build may leave its checks out: only where runner.json asks
 * for that (hwtWantsSuiteLeftOut) and once the checkout (`root`, with the
 * runner at `prefix`) typechecks.
 */
export async function hwtSkipFollowChecks(root: string, prefix: string, home: string, run: Run = spawned): Promise<boolean> {
  if (!hwtWantsSuiteLeftOut(home)) return false;
  return typechecks(root, prefix, run);
}

// deploy.mjs checks(), less the unit tests: the checkout's packages if
// missing, the repo's too when it has some (test/ loads convex from there),
// then npm run typecheck.
export async function typechecks(root: string, prefix: string, run: Run = spawned): Promise<boolean> {
  const runnerDir = path.join(root, prefix);
  const npm = process.platform === 'win32' ? path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') : path.join(path.dirname(process.execPath), 'npm');
  const ci = ['ci', '--no-audit', '--no-fund'];
  if (!installed(runnerDir) && !(await run(npm, ci, runnerDir))) return false;
  const inRepo = path.resolve(runnerDir) !== path.resolve(root);
  if (inRepo && fs.existsSync(path.join(root, 'package-lock.json')) && !installed(root) && !(await run(npm, ci, root))) return false;
  return run(npm, ['run', 'typecheck'], runnerDir);
}

// An npm ci cut off partway has no node_modules/.package-lock.json (deploy-steps.mjs packagesInstalled).
function installed(dir: string): boolean {
  return fs.existsSync(path.join(dir, 'node_modules', '.package-lock.json'));
}

// Run at background priority, on this Node (npm's shebang finds it first on
// PATH), with no THREADBEAR_* variables, as deploy.mjs's steps are. Output
// goes nowhere: a failure is seen again, and logged, in deploy.mjs's checks.
function spawned(cmd: string, args: string[], cwd: string): Promise<boolean> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('THREADBEAR_') && !k.startsWith('THREADBARE_') && k.toUpperCase() !== 'PATH') env[k] = v;
  env.PATH = [path.dirname(process.execPath), process.env.PATH ?? ''].join(path.delimiter);
  const [bin, argv] = process.platform === 'win32' ? [process.execPath, [cmd, ...args]] : inBackground(cmd, args);
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, argv, { cwd, env, stdio: 'ignore' });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), TYPECHECK_MS);
    timer.unref?.();
    child.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}
