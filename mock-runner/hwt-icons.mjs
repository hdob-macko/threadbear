// hwt: task icons on the mock runner (docs/hwt-task-icons.md), for
// features/hwt-folders-icons.feature. hwt.icons.get, hwt.icons.save and
// hwt.threadIcon.set are the real runner's methods (runner/src/hwt/task-icons.ts
// hwtTaskIconMethods) on the mock's own data folder and threads, so what the
// app reads, saves and is refused here is what a real runner would answer.
// Kept out of server.mjs, which only calls this, so Mike's changes there
// merge cleanly.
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
import { defaultTaskIcons, hwtTaskIconMethods } from '../runner/src/hwt/task-icons.ts';

export function hwtIconsMock({ home, threads, broadcast, broadcastSummary, rpcError }) {
  let refuse = null;
  let slowMs = 0;
  // The mock's threads as the runner's icon code takes them (IconRunner): a
  // thread's record here is its summary.
  const runner = {
    threads: { get: (id) => (threads.has(id) ? { rec: threads.get(id).summary } : undefined) },
    markDirty: (st) => broadcastSummary(st.rec.id),
    summary: (st) => st.rec,
  };
  const methods = hwtTaskIconMethods({ home, runner, publish: (n) => broadcast(n.method, n.params) });
  return async (method, p) => {
    switch (method) {
      case 'hwt.icons.save': {
        if (slowMs > 0) await new Promise((resolve) => setTimeout(resolve, slowMs));
        if (refuse) throw rpcError(-32602, refuse);
        return methods[method](p);
      }
      case 'hwt.icons.get':
      case 'hwt.threadIcon.set':
        return methods[method](p);
      case 'mock.hwtIcons': {
        if (p.refuse !== undefined) refuse = typeof p.refuse === 'string' && p.refuse ? p.refuse : null;
        if (typeof p.slowMs === 'number') slowMs = Math.max(0, p.slowMs);
        if (typeof p.thread === 'string') {
          const t = [...threads.values()].find((x) => x.summary.title === p.thread);
          if (!t) throw rpcError(-32602, `No mock thread called ${p.thread}`);
          methods['hwt.threadIcon.set']({ threadId: t.summary.id, key: typeof p.key === 'string' ? p.key : '' });
        }
        // The settings now in use, and the defaults, for a step to compare.
        const { icons } = p.icons !== undefined ? methods['hwt.icons.save']({ icons: p.icons }) : methods['hwt.icons.get']({});
        return { icons, defaults: defaultTaskIcons() };
      }
      default:
        throw rpcError(-32601, `Unknown method ${method}`);
    }
  };
}
