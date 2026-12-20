// hwt: task icons on the mock runner (docs/hwt-task-icons.md), for
// features/hwt-folders-icons.feature. The settings are the real runner's code
// (runner/src/hwt/task-icons.ts) on the mock's own data folder, so what the
// app reads and saves here is what a real runner would answer. Kept out of
// server.mjs, which only calls this, so Mike's changes there merge cleanly.
//
// mock.hwtIcons, the specs' own control, takes any of:
//   { thread: "<title>", key: "<key>" | "" }   that thread's task icon, as
//                                              `tb icon` sets it
//   { icons: {...} }                           saved as hwt.icons.save does and
//                                              sent to the app, as when tb or
//                                              another window saves them
//   { refuse: "<why>" | null }                 refuse every save after this, with that error
//   { slowMs: <ms> }                           answer saves that much later
// and answers { icons, defaults }: the settings in use after it, and the defaults.
import { defaultTaskIcons, getTaskIcons, saveTaskIcons, withTaskIcon } from '../runner/src/hwt/task-icons.ts';

export function hwtIconsMock({ home, threads, broadcast, broadcastSummary, rpcError }) {
  let refuse = null;
  let slowMs = 0;
  const save = (icons) => {
    const saved = saveTaskIcons(home, icons);
    broadcast('hwt.icons.updated', { icons: saved });
    return { icons: saved };
  };
  const setIcon = (t, key) => {
    const next = withTaskIcon(t.summary.startedBy, key);
    if (next) t.summary.startedBy = next;
    else delete t.summary.startedBy;
    broadcastSummary(t.summary.id);
    return { thread: t.summary };
  };
  return async (method, p) => {
    switch (method) {
      case 'hwt.icons.get':
        return { icons: getTaskIcons(home), defaults: defaultTaskIcons() };
      case 'hwt.icons.save': {
        if (slowMs > 0) await new Promise((resolve) => setTimeout(resolve, slowMs));
        if (refuse) throw rpcError(-32602, refuse);
        return save(p.icons);
      }
      case 'hwt.threadIcon.set': {
        const t = threads.get(p.threadId);
        if (!t) throw rpcError(-32004, 'Thread not found');
        if (typeof p.key !== 'string') throw rpcError(-32602, 'key must be a string ("" clears it)');
        return setIcon(t, p.key.trim());
      }
      case 'mock.hwtIcons': {
        if (p.refuse !== undefined) refuse = typeof p.refuse === 'string' && p.refuse ? p.refuse : null;
        if (typeof p.slowMs === 'number') slowMs = Math.max(0, p.slowMs);
        if (typeof p.thread === 'string') {
          const t = [...threads.values()].find((x) => x.summary.title === p.thread);
          if (!t) throw rpcError(-32602, `No mock thread called ${p.thread}`);
          setIcon(t, typeof p.key === 'string' ? p.key : '');
        }
        // The settings now in use, and the defaults, for a step to compare.
        return { ...(p.icons !== undefined ? save(p.icons) : { icons: getTaskIcons(home) }), defaults: defaultTaskIcons() };
      }
      default:
        throw rpcError(-32601, `Unknown method ${method}`);
    }
  };
}
