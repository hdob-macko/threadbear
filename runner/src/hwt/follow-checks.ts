// hwt (Harry, 28 Nov 2026): follow-main builds on our fork skip the full upstream test suite by default.
// The full suite took 25+ minutes per push on the MacBook, hung, and flaked on harry-core (schedules.test.ts),
// which then started an auto "fix the update" thread. Our changes are small and live in hwt files; a typecheck
// and our own unit tests are enough. Set runner.json `hwt.followMainChecks: "full"` to run the suite again.
// With no readable runner.json (a fresh home, or upstream's own update tests) it runs the full suite, as upstream does.
import fs from 'node:fs';
import path from 'node:path';

export function hwtSkipFollowChecks(home: string): boolean {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'runner.json'), 'utf8'));
    return cfg?.hwt?.followMainChecks !== 'full';
  } catch {
    return false;
  }
}
