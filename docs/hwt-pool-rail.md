# Pools in the model picker's rail (Harry's fork)

Harry, 20 Dec 2026: "I thought we were going to replace that top bar with
additional sidebar icons and filter using the sidebar only". He picked the
icons-only version of the mock-ups ("Icons only"), and asked for Magpie as
the default.

## What's different from Mike's picker

Mike's picker (26 Nov, da71f5ab1, "Option A") has a strip of pools across the
top and a rail of the chosen pool's providers down the left. Here, with pools
in use, the rail is the only filter:

- ★ Starred, a divider, then one 32pt tab per pool in the runner's order, then
  a divider and No pool when a login is outside every pool.
- A pool's mark: its own `icon` (a symbol name) when it has one, else the logo
  of the provider it's named after (`RunnerLogins::pool_mark_provider`), else
  its first letter in a tile, two letters when pools would share one
  (`pool_monograms`). No pool is a dashed circle.
- The pool in the runner's `defaults.poolId` (where new threads start; Magpie
  on Harry's Mac) has a small accent dot, and its tooltip says so. The
  tooltip also gives the pool's logins, best room and providers.
- The list shows every provider's models in the chosen pool
  (`ChipSettings::sections`), under provider names when it has more than one.
  No pool keeps its headings, for the "Pins to" hint.
- Starred lists each starred model once (`starred_by_pool`): under the pool
  showing when it has the model, else the first pool in rail order that
  does. Picking it moves the thread to that pool. The search box filters
  the starred list by name.
- Without pools the rail is providers, as Mike's.

The Login line at the foot speaks for the thread's own provider when the
pool has it, else the pool's first provider.

## Carrying it across Mike's releases

All of it is in `ModelPickerView` in `desktop/gpui/src/composer_chips.rs`
(`listed_by_pool`, `render_pool_rail`, `render_rail`, `rail_tab`, and the
starred branch of `render_model_list`), plus the helpers at the end of
`ChipSettings` and `pool_mark_provider` / `pool_monogram(s)` in
`desktop/core/src/logins.rs`. `render_pool_strip` is gone. If a release
changes the strip, drop its change. If it changes the provider rail, apply
the change to `render_provider_rail` / `render_rail`. Specs:
`features/composer-chips.feature` (no "Provider: X" clicks with pools).

## Phones

The iPhone and Android pickers (`ModelPickerSheet`, Mike's 4a92f2e03) still
have Mike's layout: a pool strip and provider pills. They're a follow-up.
