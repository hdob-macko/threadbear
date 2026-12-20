// hwt (Harry's fork): the limits on the runner's own `ps` calls, and what one that runs out means.
//
// On 19 Dec 2026, with Harry's Mac at a load of about 240, three `ps -ax` the live runner had started
// were stuck for three to six minutes: none of them had a limit, and the scan that starts them
// (ProcessRegistry.scan) does nothing while its last one is out.
//
// Why ps sticks (docs/hwt-ps-limit.md): macOS makes a list of every process wait for any program
// that's halfway through starting, and on a busy Mac one can be for minutes. A look at one process
// waits only for that one. Neither wait can be cut short: a ps that's killed meanwhile stays until
// it's over. So a limit here is on the waiting for ps, and ends ps too where it will go.
//
// A limit makes a new answer possible, "ps didn't say", and it must never be read as "no such
// process": that is what lets a second runner take the data dir, a draining runner's CLIs be swept
// and a recycled number's process group be stopped. So a look has three answers: the process, null
// (ps answered, and there is none), and 'unsure'.
import { execFile, execFileSync } from 'node:child_process';

export type Unsure = 'unsure';

// A look at the whole process table. At that load it came back in under 2 s three times in four,
// and took up to 18 s otherwise, so it's given up on here and the next scan asks again.
export const TABLE_LIMIT_MS = 10_000;
// How many ps may be left behind at once, killed and not gone. They're all waiting for the same
// program to start, and so would another be.
const MOST_LEFT = 3;
let left = 0;

// `ps` with these arguments, as text, in `ms` at most whatever becomes of the process: node's own
// `timeout` kills it and then waits for it to exit. Past the limit it's killed, and a second later
// let go of.
export function psText(args: string[], ms = TABLE_LIMIT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    if (left >= MOST_LEFT) return reject(new Error(`${left} ps that were stopped earlier haven't gone yet`));
    let child: ReturnType<typeof execFile> | undefined;
    let letGo = false;
    const late = setTimeout(() => {
      letGo = true;
      left++;
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      child?.unref();
      reject(new Error(`ps was still running ${ms} ms after it was started, and didn't stop when told to`));
    }, ms + 1000);
    child = execFile('/bin/ps', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: ms, killSignal: 'SIGKILL' }, (err, stdout) => {
      clearTimeout(late);
      if (letGo) left--;
      else if (!err) resolve(stdout);
      else reject((err as { killed?: boolean }).killed ? new Error(`ps didn't answer in ${ms} ms`) : err);
    });
  });
}

// A look at one process, with the runner waiting on it: every `ps` it takes together. Ten times the
// longest one seen at that load (0.3 s).
export const LOOK_LIMIT_MS = 3000;
// After one that ran out the next ones don't wait for ps at all for this long, so a list of
// processes to look at can't hold the runner up for its length times the limit. The process it ran
// out on is left twice as long each time, up to a minute, as it can be halfway through starting a
// program for minutes and every look at it till then stops the runner for the whole limit.
export const HOLD_OFF_MS = 5000;
const MOST_HOLD_OFF_MS = 60_000;

let heldOffUntil = 0;
const unanswered = new Map<number, { wait: number; until: number }>();

// How long a look at this process starting now may take, in ms: 0 while ps has just failed to answer.
export function lookLimit(pid: number, now = performance.now()): number {
  return now < Math.max(heldOffUntil, unanswered.get(pid)?.until ?? 0) ? 0 : LOOK_LIMIT_MS;
}

// These columns of one process from `ps`, with the whole runner waiting for it, `ms` at most; throws
// as execFileSync does. A shell runs it, as what node stops and then waits for is what it started:
// with ps itself the limit doesn't hold (a 0.5 s one took 2 s). A ps that can't be stopped is left
// to end by itself.
export function psOf(pid: number, columns: string, ms: number, env: NodeJS.ProcessEnv = process.env): string {
  const out = execFileSync('/bin/sh', ['-c', '/bin/ps -o "$1" -p "$2"; exit $?', 'ps', columns, String(pid)], { encoding: 'utf8', env, timeout: Math.max(1, Math.ceil(ms)), killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'] });
  unanswered.delete(pid);
  return out;
}

// What a psOf that threw means. ps exits 1 and prints nothing when there's no such process. Stopped
// at its limit, killed or not started (no processes to spare), it said nothing about it. A machine
// with no ps at all (a bare Linux box, where the shell says 126 or 127) never will, so there "gone"
// stands, as it did before limits: a stale lock there could otherwise never be taken over.
export function lookFailed(pid: number, e: unknown, now = performance.now()): null | Unsure {
  const err = e as { status?: unknown; stdout?: unknown; code?: unknown };
  const noPs = err?.code === 'ENOENT' || err?.status === 126 || err?.status === 127;
  if (noPs || (err?.status === 1 && !String(err.stdout ?? '').trim())) {
    unanswered.delete(pid);
    return null;
  }
  if (err?.code === 'ETIMEDOUT') {
    const wait = Math.min(2 * (unanswered.get(pid)?.wait ?? HOLD_OFF_MS / 2), MOST_HOLD_OFF_MS);
    unanswered.set(pid, { wait, until: now + wait });
    heldOffUntil = now + HOLD_OFF_MS;
  }
  return 'unsure';
}

// Tests start each case with ps answering.
export function forgetHoldOff(): void {
  heldOffUntil = 0;
  unanswered.clear();
}
