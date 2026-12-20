// hwt: `tb icon`, `tb icons` and `tb new --task-icon` (src/hwt/task-icons-cli.ts,
// docs/hwt-task-icons.md "CLI"), through a real server with the real gate and
// the real tb, as an Event Inbox worker's shell runs them: with the thread's
// own key. The 19 Dec 2026 review found none of it tested. What the gate
// decides is tested on its own in hwt-task-icons.test.ts; this says it's wired
// in, and that what tb prints and sends is what the docs say.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makeHarness } from '../helpers/fakes.ts';
import { patiently } from '../helpers/patience.ts';
import { RpcServer } from '../../src/rpc.ts';
import { RunnerClient } from '../../src/client.ts';
import { readRunnerJson, readToken, writeRunnerJson } from '../../src/config.ts';
import { nullLogger } from '../../src/log.ts';
import { threadKey } from '../../src/rpc-auth.ts';
import { CallerGate, OUTSIDE_KEY_REFUSED } from '../../src/rpc-gate.ts';
import { defaultTaskIcons, EVENT_INBOX_FOLDERS, getTaskIcons, hwtTaskIconMethods, type TaskIcons } from '../../src/hwt/task-icons.ts';
import type { PermissionMode } from '../../src/protocol.ts';

const TB = path.join(import.meta.dirname, '..', '..', 'bin', 'tb');
const [WORKER, MAGPIE] = EVENT_INBOX_FOLDERS as [string, string];

// A runner with the icon methods main.ts adds, behind the gate a thread's key meets.
async function serve() {
  const h = makeHarness();
  const token = readToken(h.home);
  const gate = new CallerGate({ runner: h.runner });
  const methods = hwtTaskIconMethods({ home: h.cfg.home, runner: h.runner, publish: (n) => h.runner.publish(n as never) });
  const server = new RpcServer({ host: '127.0.0.1', port: 0, token, runner: h.runner, log: nullLogger, gate, methods });
  const { port } = await server.listen();
  const url = `ws://127.0.0.1:${port}/rpc`;
  // tb as a thread's shell has it (its id and key, so the gate applies), or
  // with neither, as Harry at a terminal or the Event Inbox router has it.
  const tb = (args: string[], as?: { id: string; own?: false }) => {
    let out = '';
    let err = '';
    const p = spawn(process.execPath, [TB, ...args], {
      env: {
        ...process.env,
        THREADBEAR_HOME: h.home,
        THREADBEAR_RUNNER_HOME: h.home,
        THREADBEAR_URL: url,
        THREADBEAR_THREAD_ID: as?.id ?? '',
        // own: false is a thread's id with the runner's token, as tb.test.ts's
        // "inside a thread" calls have it; otherwise the thread's own key.
        THREADBEAR_THREAD_KEY: as && as.own !== false ? threadKey(token, as.id) : '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    // close, not exit: by then stdout and stderr have both been read to the end.
    return new Promise<{ code: number | null; out: string; err: string }>((r) => p.once('close', (code) => r({ code, out, err })));
  };
  const thread = (mode: PermissionMode, title: string = mode) => h.runner.create({ text: title, accountId: 'claude-3', permissionMode: mode }).thread;
  const icon = (id: string) => h.runner.get(id).startedBy?.icon;
  return { h, server, token, url, tb, thread, icon };
}

// What runner.json keeps under hwt.icons.
const stored = (home: string) => (readRunnerJson(home) as { hwt?: { icons?: unknown } }).hwt?.icons;
function store(home: string, icons: unknown): void {
  const json = readRunnerJson(home) as { hwt?: Record<string, unknown> };
  writeRunnerJson(home, { ...json, hwt: { ...(json.hwt ?? {}), icons } } as never);
}

test('tb icons list shows the settings in use: the defaults, less what runner.json took out, with its own over them', async () => {
  const s = await serve();
  try {
    // As runner.json keeps them: only what differs from the defaults.
    store(s.h.home, {
      mode: 'folder',
      folderFallback: 'folder',
      folders: { '/work/clinic/': 'make' },
      removedFolders: [MAGPIE],
      library: { custom: { title: 'Custom thing', symbol: 'star' } },
      removed: ['zite-mark'],
    });
    const [json, plain, bare, wrongSub, wrongFlag] = await Promise.all([
      s.tb(['icons', 'list', '--json']),
      s.tb(['icons', 'list']),
      s.tb(['icons']),
      s.tb(['icons', 'save']),
      s.tb(['icons', 'list', '--from', 'Event Inbox']),
    ]);
    assert.equal(json.code, 0, json.err);
    const listed = JSON.parse(json.out) as TaskIcons;
    assert.deepEqual(listed, getTaskIcons(s.h.cfg.home), 'what the runner has in use');
    assert.equal(listed.mode, 'folder');
    assert.equal(listed.folderFallback, 'folder');
    assert.deepEqual(listed.folders, { [WORKER]: 'event-inbox', '/work/clinic': 'make' }, 'the Magpie worker folder taken out, ours added');
    assert.deepEqual(listed.library.custom, { title: 'Custom thing', symbol: 'star' });
    assert.equal(listed.library['zite-mark'], undefined, 'a removed default stays removed');
    assert.deepEqual(listed.library.fillout, defaultTaskIcons().library.fillout, 'the defaults it left alone are there');

    assert.equal(plain.code, 0, plain.err);
    const lines = plain.out.trimEnd().split('\n');
    assert.equal(lines[0], 'Mode: folder icons only');
    assert.equal(lines[1], "Folder fallback, for a folder whose key isn't in the library: folder");
    assert.deepEqual(lines.slice(2, 5), ['Folders:', `  ${WORKER}  ->  event-inbox`, '  /work/clinic  ->  make']);
    assert.equal(lines[5], 'Library:');
    assert.match(plain.out, /^ {2}fillout +Fillout {2}\[full\/fillout\.png\]$/m);
    assert.match(plain.out, /^ {2}zite +Zite {2}\[full\/zite\.svg\] {2}\(square\.stack\.3d\.up\)$/m);
    assert.match(plain.out, /^ {2}custom +Custom thing {2}\(star\)$/m);
    assert.doesNotMatch(plain.out, /zite-mark/);
    assert.equal(bare.code, 0);
    assert.equal(bare.out, plain.out, 'tb icons on its own lists them');

    assert.equal(wrongSub.code, 1);
    assert.match(wrongSub.err, /^Usage: tb icons list \[--json\]$/m);
    assert.equal(wrongFlag.code, 2);
    assert.match(wrongFlag.err, /^tb icons doesn't take --from\. It takes --json\./);
  } finally {
    await s.server.close();
  }
});

test('tb icon --help and tb icons --help each give their own line, and tb --help lists both', async () => {
  const s = await serve();
  try {
    const [icon, icons, all] = await Promise.all([s.tb(['icon', '--help']), s.tb(['icons', '--help']), s.tb(['--help'])]);
    assert.equal(icon.code, 0);
    assert.equal(icon.out.trimEnd(), '  tb icon <threadId|self> <key>   the task icon on a thread\'s row (hwt; "none" clears it)');
    assert.equal(icons.code, 0);
    assert.equal(icons.out.trimEnd(), '  tb icons list [--json]          the task icon library, folder icons and mode (hwt)');
    assert.match(all.out, /tb icon <threadId\|self> <key>/);
    assert.match(all.out, /tb icons list \[--json\]/);
  } finally {
    await s.server.close();
  }
});

test('a save over the RPC keeps only the differences in runner.json, every client hears of it, and tb reads it back whole', async () => {
  const s = await serve();
  const app = await RunnerClient.connect(s.url, s.token);
  const heard: TaskIcons[] = [];
  app.onNotification((method, params) => {
    if (method === 'hwt.icons.updated') heard.push((params as { icons: TaskIcons }).icons);
  });
  try {
    // The whole settings, as the panel shows them and sends them.
    const whole = defaultTaskIcons();
    whole.mode = 'folder';
    whole.library.make = { title: 'Make.com', symbol: 'gearshape' };
    whole.library.custom = { title: 'Custom', symbol: 'star' };
    delete whole.library['zite-mark'];
    whole.folders = { [WORKER]: 'event-inbox', '/work/clinic': 'make' };
    const saved = await s.tb(['rpc', 'hwt.icons.save', JSON.stringify({ icons: whole })]);
    assert.equal(saved.code, 0, saved.err);
    assert.deepEqual(stored(s.h.home), {
      mode: 'folder',
      folders: { '/work/clinic': 'make' },
      removedFolders: [MAGPIE],
      library: { make: { title: 'Make.com', symbol: 'gearshape' }, custom: { title: 'Custom', symbol: 'star' } },
      removed: ['zite-mark'],
    });
    await patiently(() => heard.length === 1);
    assert.deepEqual(heard[0], whole, 'hwt.icons.updated carries the settings now in use');
    const back = await s.tb(['icons', 'list', '--json']);
    assert.equal(back.code, 0, back.err);
    assert.deepEqual(JSON.parse(back.out), whole);

    // Not from a thread below Full access: the file is left as it was.
    const me = s.thread('auto');
    const refused = await s.tb(['rpc', 'hwt.icons.save', JSON.stringify({ icons: defaultTaskIcons() })], { id: me.id });
    assert.equal(refused.code, 1);
    assert.match(refused.err, /This thread is on Auto, so calling hwt\.icons\.save needs the user's OK/);
    assert.deepEqual(JSON.parse((await s.tb(['icons', 'list', '--json'], { id: me.id })).out), whole, 'it can still read them');
    assert.equal(heard.length, 1);
    // Saving the defaults keeps nothing, so later changes to them arrive.
    assert.equal((await s.tb(['rpc', 'hwt.icons.save', JSON.stringify({ icons: defaultTaskIcons() })])).code, 0);
    assert.deepEqual(stored(s.h.home), {});
  } finally {
    app.close();
    await s.server.close();
  }
});

test('inside a thread, tb icon self sets its task icon with its own key, notes a key the library lacks, and none clears it', async () => {
  const s = await serve();
  try {
    const me = s.thread('auto', 'Booking failed');
    const as = { id: me.id };
    const set = await s.tb(['icon', 'self', 'make', '--json'], as);
    assert.equal(set.code, 0, set.err);
    assert.deepEqual(JSON.parse(set.out), { threadId: me.id, key: 'make' });
    assert.equal(set.err, '', 'make is in the library: nothing to note');
    assert.equal(s.icon(me.id), 'hwt:make');

    const odd = await s.tb(['icon', 'self', 'not-in-library'], as);
    assert.equal(odd.code, 0, odd.err);
    assert.equal(odd.out.trim(), `${me.id.slice(0, 8)} not-in-library`);
    assert.match(odd.err, /^Note: "not-in-library" isn't in the icon library, so the row keeps its folder or normal icon\. Known: event-inbox, fillout,/);
    assert.equal(s.icon(me.id), 'hwt:not-in-library', 'set all the same');

    const bad = await s.tb(['icon', 'self', 'Not A Key'], as);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /"Not A Key" isn't a usable icon key/);
    assert.equal(s.icon(me.id), 'hwt:not-in-library', 'left as it was');

    const cleared = await s.tb(['icon', 'self', 'none'], as);
    assert.equal(cleared.code, 0, cleared.err);
    assert.equal(cleared.out.trim(), `${me.id.slice(0, 8)} (no task icon)`);
    assert.equal(s.icon(me.id), undefined);
    assert.equal(s.h.runner.get(me.id).startedBy, undefined, 'no "Started by Task" left on a thread that had no byline');

    // By a prefix of its id too, as tb takes ids.
    assert.equal((await s.tb(['icon', me.id.slice(0, 8), 'n8n'], as)).code, 0);
    assert.equal(s.icon(me.id), 'hwt:n8n');
  } finally {
    await s.server.close();
  }
});

// Only these two: tb icon with a thread and no key clears that thread's icon
// (task-icons-cli.ts takes a missing key as "none"), so it isn't here.
test('tb icon self outside a thread says it only works inside one, and tb icon naming no thread says how it is used', async () => {
  const s = await serve();
  try {
    const [self, noThread] = await Promise.all([s.tb(['icon', 'self', 'make']), s.tb(['icon'])]);
    assert.equal(self.code, 1);
    assert.match(self.err, /tb icon self only works inside a Threadbear thread \(THREADBEAR_THREAD_ID is not set\)/);
    assert.equal(noThread.code, 1);
    assert.match(noThread.err, /^Usage: tb icon <threadId\|self> <key>/m);
  } finally {
    await s.server.close();
  }
});

test("below Full access tb icon on another thread is refused and changes nothing; Full access sets it", async () => {
  const s = await serve();
  try {
    const other = s.thread('ask', 'Someone else');
    const auto = s.thread('auto');
    const full = s.thread('full');
    const refused = await s.tb(['icon', other.id.slice(0, 8), 'n8n'], { id: auto.id });
    assert.equal(refused.code, 1);
    assert.match(refused.err, /This thread is on Auto, so calling hwt\.threadIcon\.set needs the user's OK\. Ask them to do it in the app\./);
    assert.equal(s.icon(other.id), undefined);
    const done = await s.tb(['icon', other.id.slice(0, 8), 'n8n'], { id: full.id });
    assert.equal(done.code, 0, done.err);
    assert.equal(s.icon(other.id), 'hwt:n8n');
  } finally {
    await s.server.close();
  }
});

test('a thread an email holds back reads the icons with tb but sets none, not even its own', async () => {
  const s = await serve();
  try {
    const held = s.thread('full', 'Mail triage');
    s.h.runner.threads.get(held.id)!.rec.outside = { source: 'email', since: '2026-12-20T10:00:00Z' };
    const [list, set] = await Promise.all([s.tb(['icons', 'list', '--json'], { id: held.id }), s.tb(['icon', 'self', 'gmail'], { id: held.id })]);
    assert.equal(list.code, 0, list.err);
    assert.deepEqual(JSON.parse(list.out), defaultTaskIcons());
    assert.equal(set.code, 1);
    assert.ok(set.err.includes(OUTSIDE_KEY_REFUSED), set.err);
    assert.equal(s.icon(held.id), undefined);
  } finally {
    await s.server.close();
  }
});

test('tb new --task-icon starts a thread with it: a tool\'s with --from, a stand-in "Task" without, and a thread\'s own through the gate', async () => {
  const s = await serve();
  try {
    const me = s.thread('auto', 'Event Inbox router');
    const [router, plain, agent, agentTool] = await Promise.all([
      s.tb(['new', 'Booking failed', '--account', 'claude-3', '--task-icon', 'make', '--from', 'Event Inbox', '--why', 'inc_1']),
      s.tb(['new', 'Look at the flow', '--account', 'claude-3', '--task-icon', 'n8n']),
      s.tb(['new', 'Check the form', '--account', 'claude-3', '--task-icon', 'fillout'], { id: me.id }),
      s.tb(['new', 'Check the payment', '--account', 'claude-3', '--task-icon', 'stripe', '--from', 'Event Inbox'], { id: me.id }),
    ]);
    for (const r of [router, plain, agent, agentTool]) assert.equal(r.code, 0, r.err);
    assert.deepEqual(s.h.runner.get(router.out.trim()).startedBy, { kind: 'tool', label: 'Event Inbox', why: 'inc_1', icon: 'hwt:make' });
    assert.deepEqual(s.h.runner.get(plain.out.trim()).startedBy, { kind: 'tool', label: 'Task', icon: 'hwt:n8n' });
    // With its own key: the gate names the thread that started it (the
    // summary adds its title), keeps the icon, and its mode.
    const a = s.h.runner.get(agent.out.trim());
    assert.deepEqual(a.startedBy, { kind: 'thread', label: 'Agent', threadId: me.id, threadTitle: 'Event Inbox router', icon: 'hwt:fillout' });
    assert.equal(a.permissionMode, 'auto');
    const { threadTitle: _t, ...tool } = s.h.runner.get(agentTool.out.trim()).startedBy ?? {};
    assert.deepEqual(tool, { kind: 'tool', label: 'Event Inbox', threadId: me.id, icon: 'hwt:stripe' });
  } finally {
    await s.server.close();
  }
});
