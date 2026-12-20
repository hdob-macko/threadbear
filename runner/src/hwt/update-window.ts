// hwt (Harry, 20 Dec 2026): when a runner following main may build and switch to a new release.
// The MacBook switched three times in a working day, each time under heavy load (npm ci, the
// smoke test, Spotlight indexing the new release), and the app showed "Couldn't load this
// thread" while the new runner caught up. runner.json `hwt.updateWindow` keeps that to quiet
// hours: outside the window the updater still looks at main, but holds the build (and so the
// switch) until the window opens. `tb updates now` builds straight away, for an urgent fix.
//
//   "hwt": { "updateWindow": { "from": "22:00", "to": "07:00", "timeZone": "Europe/London" } }
//   "hwt": { "updateWindow": "22:00-07:00 Europe/London" }      (the same, in one string)
//
// The time zone is optional (the Mac's own when left out). A window that crosses midnight, as
// above, is fine. A setting that can't be read holds nothing and says so in the reason.
import fs from 'node:fs';
import path from 'node:path';

export type UpdateWindow = {
  from: number; // minutes after midnight
  to: number;
  timeZone?: string;
  label: string; // "22:00-07:00 Europe/London"
};

export type WindowSetting = { window: UpdateWindow } | { problem: string } | undefined;

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;

function minutes(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined;
  const m = HHMM.exec(s.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
}

function pad(n: number): string {
  return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
}

function validZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// runner.json's hwt.updateWindow, as written.
export function parseUpdateWindow(v: unknown): WindowSetting {
  if (v === undefined || v === null || v === false) return undefined;
  let from: unknown, to: unknown, tz: unknown;
  if (typeof v === 'string') {
    const m = /^\s*(\S+)\s*-\s*(\S+)(?:\s+(\S+))?\s*$/.exec(v);
    if (!m) return { problem: `hwt.updateWindow "${v}" isn't like "22:00-07:00 Europe/London"` };
    [, from, to, tz] = m;
  } else if (typeof v === 'object') {
    ({ from, to, timeZone: tz } = v as Record<string, unknown>);
  } else {
    return { problem: 'hwt.updateWindow should be a string like "22:00-07:00 Europe/London" or { from, to, timeZone }' };
  }
  const a = minutes(from);
  const b = minutes(to);
  if (a === undefined || b === undefined) return { problem: 'hwt.updateWindow needs from and to as HH:MM, like 22:00 and 07:00' };
  if (a === b) return { problem: 'hwt.updateWindow starts and ends at the same time' };
  if (tz !== undefined && (typeof tz !== 'string' || !validZone(tz))) return { problem: `hwt.updateWindow's time zone ${String(tz)} isn't one this Mac knows` };
  const timeZone = typeof tz === 'string' ? tz : undefined;
  return { window: { from: a, to: b, ...(timeZone ? { timeZone } : {}), label: `${pad(a)}-${pad(b)}${timeZone ? ` ${timeZone}` : ''}` } };
}

// Read from runner.json each time, so setting it needs no restart. No file, or
// one that isn't JSON, is no window (the runner's own config load says what's wrong).
export function readUpdateWindow(home: string): WindowSetting {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'runner.json'), 'utf8'));
    return parseUpdateWindow(cfg?.hwt?.updateWindow);
  } catch {
    return undefined;
  }
}

// Minutes after midnight at `now`, in the window's time zone.
function localMinutes(w: UpdateWindow, now: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(w.timeZone ? { timeZone: w.timeZone } : {}) }).formatToParts(new Date(now));
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return (h % 24) * 60 + m;
}

export function insideWindow(w: UpdateWindow, now: number): boolean {
  const t = localMinutes(w, now);
  return w.from < w.to ? t >= w.from && t < w.to : t >= w.from || t < w.to;
}

// How long until the window next opens (0 inside it), to the minute. The wall
// clock's gap, then put right by however far a clock change in between moved
// the local time (London's 03:00 is two hours after midnight on 29 Mar 2026).
export function untilOpen(w: UpdateWindow, now: number): number {
  if (insideWindow(w, now)) return 0;
  const minute = now - (now % 60_000);
  const wall = (((w.from - localMinutes(w, minute)) % 1440) + 1440) % 1440;
  const at = minute + wall * 60_000;
  const off = ((((w.from - localMinutes(w, at)) % 1440) + 2160) % 1440) - 720;
  return Math.max(0, at + off * 60_000 - now);
}

// `tb updates now` holds for this long at most: one build, not the rest of the day.
export const UPDATE_NOW_MS = 60 * 60_000;
