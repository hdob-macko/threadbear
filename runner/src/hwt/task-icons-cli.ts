// hwt: `tb icon` and `tb icons` (docs/hwt-task-icons.md). Kept out of cli.ts so
// upstream changes to it merge cleanly.
import type { ThreadSummary } from '../protocol.ts';
import { type TaskIcons, taskIconKey } from './task-icons.ts';

export { withTaskIcon } from './task-icons.ts';

type Client = { call<T>(method: string, params?: unknown): Promise<T> };
type Flags = Record<string, string | boolean | string[] | undefined>;

// tb icon <threadId|self> <key>   ("" or "none" clears it)
// tb icons list [--json]
export async function hwtIconCommand(
  client: Client,
  cmd: string,
  args: string[],
  f: Flags,
  resolveId: (client: never, prefix: string | undefined) => Promise<string>,
): Promise<number> {
  if (cmd === 'icon') {
    const who = args[0];
    const key = args[1] === undefined || args[1] === 'none' ? '' : args[1];
    if (!who) throw new Error('Usage: tb icon <threadId|self> <key>   (tb icons list shows the keys)');
    const id = who === 'self' ? process.env.THREADBEAR_THREAD_ID : await resolveId(client as never, who);
    if (!id) throw new Error('tb icon self only works inside a Threadbear thread (THREADBEAR_THREAD_ID is not set).');
    const { icons } = await client.call<{ icons: TaskIcons }>('hwt.icons.get', {});
    if (key && !icons.library[key]) console.error(`Note: "${key}" isn't in the icon library, so the row keeps its folder or normal icon. Known: ${Object.keys(icons.library).join(', ')}`);
    const r = await client.call<{ thread: ThreadSummary }>('hwt.threadIcon.set', { threadId: id, key });
    if (f.json) console.log(JSON.stringify({ threadId: r.thread.id, key: taskIconKey(r.thread.startedBy) ?? null }));
    else console.log(`${r.thread.id.slice(0, 8)} ${taskIconKey(r.thread.startedBy) ?? '(no task icon)'}`);
    return 0;
  }
  // icons
  const sub = args[0] ?? 'list';
  if (sub !== 'list') throw new Error('Usage: tb icons list [--json]');
  const { icons } = await client.call<{ icons: TaskIcons }>('hwt.icons.get', {});
  if (f.json) {
    console.log(JSON.stringify(icons, null, 2));
    return 0;
  }
  console.log(`Mode: ${icons.mode === 'task' ? 'task icons, then folder icons' : 'folder icons only'}`);
  console.log(`Folder fallback, for a folder whose key isn't in the library: ${icons.folderFallback || '(normal tile)'}`);
  console.log('Folders:');
  for (const [dir, k] of Object.entries(icons.folders)) console.log(`  ${dir}  ->  ${k}`);
  console.log('Library:');
  const w = Math.max(...Object.keys(icons.library).map((k) => k.length), 4);
  for (const [k, e] of Object.entries(icons.library)) console.log(`  ${k.padEnd(w)}  ${e.title}${e.picture ? `  [${e.picture}]` : ''}${e.symbol ? `  (${e.symbol})` : ''}`);
  return 0;
}
