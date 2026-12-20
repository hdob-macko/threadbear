// A task's icon on its row, and Settings › Folders & icons (hwt,
// features/hwt-folders-icons.feature, docs/hwt-task-icons.md). The runner's
// side is the mock's (mock.hwtIcons, mock-runner/hwt-icons.mjs), which
// answers with the real runner's icon code.
//
// What these read of the app's dump (automation builds):
// - on a sidebar row, `taskIcon`: the library key of the icon its tile draws
//   in place of the normal one, its task's or else its folder's
//   (hwt_task_icons::drawn_key), or null for the normal tile, always given:
//   a row without the field fails "shows no task icon" rather than passing;
// - `settingsWindow.foldersIcons` while that tab is open: FoldersIcons below,
//   what the panel last drew (settings_window/folders_icons.rs), so a
//   change it shows has been through its refill of the box.
// Buttons are pressed by their tooltip with Settings' own step ("I press
// ... in Settings"); the panel's tooltips say what each does.
import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
import type { Dump } from '../support/driver.ts';
import type { ThreadbearWorld } from '../support/world.ts';

type Icons = { mode: string; folderFallback: string; folders: Record<string, string>; library: Record<string, { title: string; picture?: string; symbol?: string }> };
type FoldersIcons = {
  // The words after "Rows show": "Task icons (folder icon if none)" or "Folder icons only".
  rowsShow: string;
  // The words after "Folder fallback": "none (normal tile)" or the key.
  fallback: string;
  folders: { path: string; key: string }[];
  library: { key: string; title: string }[];
  // The JSON box's text, and the line under it ("Saved.", or why not).
  box: string;
  status: string | null;
  // Whether it says it's showing the built-in icons, the runner not having sent its own.
  builtIn: boolean;
  buttons: { label: string; tip: string; disabled: boolean; loading: boolean }[];
};

const panel = (d: Dump) => (d as unknown as { settingsWindow?: { foldersIcons?: FoldersIcons | null } | null }).settingsWindow?.foldersIcons ?? undefined;
const taskIcon = (world: ThreadbearWorld, d: Dump, title: string) => (world.thread(d, title) as { taskIcon?: string | null } | undefined)?.taskIcon;
const boxed = (p: FoldersIcons | undefined): Icons | undefined => {
  try {
    return p ? (JSON.parse(p.box) as Icons) : undefined;
  } catch {
    return undefined;
  }
};
const button = (p: FoldersIcons | undefined, label: string) => p?.buttons.find((b) => b.label === label);

// The runner's side: what mock.hwtIcons answers, the settings in use and the defaults.
async function runner(world: ThreadbearWorld, params: Record<string, unknown> = {}): Promise<{ icons: Icons; defaults: Icons }> {
  return JSON.parse(await world.app.do({ cmd: 'mock', method: 'hwtIcons', params })) as { icons: Icons; defaults: Icons };
}

Given('the thread {string} has the task icon {string}', async function (this: ThreadbearWorld, title: string, key: string) {
  await this.until(`a thread called "${title}"`, (d) => this.thread(d, title));
  await runner(this, { thread: title, key });
});

Given('the runner refuses to save icons, saying {string}', async function (this: ThreadbearWorld, why: string) {
  await runner(this, { refuse: why });
});

Given('the runner takes {int} seconds to save icons', async function (this: ThreadbearWorld, seconds: number) {
  await runner(this, { slowMs: seconds * 1000 });
});

// As tb or another Mac's window saves them: hwt.icons.updated reaches the app.
When('someone else saves icon settings that show folder icons only', async function (this: ThreadbearWorld) {
  await runner(this, { icons: { mode: 'folder' } });
});

When('someone else saves icon settings with the folder fallback {string}', async function (this: ThreadbearWorld, key: string) {
  await runner(this, { icons: { folderFallback: key } });
});

Then('the row {string} shows the task icon {string}', async function (this: ThreadbearWorld, title: string, key: string) {
  await this.until(`"${title}" drawing the task icon ${key}`, (d) => taskIcon(this, d, title) === key);
});

// Null, as the dump says it: a dump with no taskIcon can't tell, so it fails.
Then('the row {string} shows no task icon', async function (this: ThreadbearWorld, title: string) {
  await this.until(`"${title}" with its own tile, no task icon`, (d) => taskIcon(this, d, title) === null);
});

// Before the runner has answered: the save's button still spinning.
Then('the row {string} shows no task icon while the save is on its way', async function (this: ThreadbearWorld, title: string) {
  await this.until(`"${title}" without its task icon while the save spins`, (d) => taskIcon(this, d, title) === null && button(panel(d), 'Folder icons only')?.loading === true);
});

Then('Folders & icons says rows show {string}', async function (this: ThreadbearWorld, words: string) {
  await this.until(`Folders & icons saying rows show ${words}`, (d) => panel(d)?.rowsShow === words);
});

Then('Folders & icons lists the folder {string} as {string}', async function (this: ThreadbearWorld, path: string, key: string) {
  await this.until(`Folders & icons listing ${path} as ${key}`, (d) => panel(d)?.folders.some((f) => f.path === path && f.key === key));
});

Then('Folders & icons has {string} titled {string} in its library', async function (this: ThreadbearWorld, key: string, title: string) {
  await this.until(`${key} titled ${title} in the icon library`, (d) => panel(d)?.library.some((e) => e.key === key && e.title === title));
});

Then("the Folders & icons box holds the runner's settings", async function (this: ThreadbearWorld) {
  const { icons } = await runner(this);
  await this.until("the box holding the runner's icon settings", (d) => {
    const box = boxed(panel(d));
    try {
      assert.deepEqual(box, icons);
      return true;
    } catch {
      return false;
    }
  });
});

Then('the Folders & icons box holds the defaults', async function (this: ThreadbearWorld) {
  const { defaults } = await runner(this);
  await this.until('the box holding the default icons', (d) => {
    try {
      assert.deepEqual(boxed(panel(d)), defaults);
      return true;
    } catch {
      return false;
    }
  });
});

// Once, from the dump as it is now: for after the panel has shown a change
// and had a moment more, so a refill that came late would have landed.
Then('the Folders & icons box still holds the defaults', async function (this: ThreadbearWorld) {
  const { defaults } = await runner(this);
  assert.deepEqual(boxed(panel(await this.app.dump())), defaults, 'the box lost the edits not saved yet');
});

Then('Folders & icons says the folder fallback is {string}', async function (this: ThreadbearWorld, words: string) {
  await this.until(`Folders & icons saying the folder fallback is ${words}`, (d) => panel(d)?.fallback === words);
});

Then('the Folders & icons box shows folder icons only', async function (this: ThreadbearWorld) {
  await this.until('the box with mode folder', (d) => boxed(panel(d))?.mode === 'folder');
});

Then("Folders & icons doesn't say it's showing the built-in icons", async function (this: ThreadbearWorld) {
  await this.until("Folders & icons showing the runner's icons", (d) => panel(d)?.builtIn === false);
});

Then('Folders & icons says {string}', async function (this: ThreadbearWorld, status: string) {
  await this.until(`Folders & icons saying "${status}"`, (d) => panel(d)?.status === status);
});

Then('in Folders & icons {string} spins, saying {string}', async function (this: ThreadbearWorld, label: string, tip: string) {
  await this.until(`${label} spinning`, (d) => {
    const b = button(panel(d), label);
    return b?.loading === true && b.tip === tip;
  });
});

Then('in Folders & icons {string} and {string} are greyed out, saying {string}', async function (this: ThreadbearWorld, one: string, other: string, tip: string) {
  await this.until(`${one} and ${other} greyed out`, (d) =>
    [one, other].every((label) => {
      const b = button(panel(d), label);
      return b?.disabled === true && b.tip === tip;
    }));
});

Then('in Folders & icons {string} can be pressed again', async function (this: ThreadbearWorld, label: string) {
  await this.until(`${label} ready`, (d) => {
    const b = button(panel(d), label);
    return b !== undefined && !b.disabled && !b.loading;
  });
});

Then("the runner's icon settings show folder icons only", async function (this: ThreadbearWorld) {
  assert.equal((await runner(this)).icons.mode, 'folder');
});

Then("the runner's icon settings show task icons", async function (this: ThreadbearWorld) {
  assert.equal((await runner(this)).icons.mode, 'task');
});

Then("the runner's icon settings are the defaults", async function (this: ThreadbearWorld) {
  const { icons, defaults } = await runner(this);
  assert.deepEqual(icons, defaults);
});
