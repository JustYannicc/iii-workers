# ui-sdk-effect

[ui-sdk](https://github.com/vercel-labs/ui)'s components rendered by Effect UI (`effect/ui`, Effect's renderer in `effect` 4.2), through `@ui-sdk/effect`, for pages of ours that are not in iii's console. A page in iii's console draws with Dashboard Blocks from `console-blocks` instead, as [`iii-effect-ui`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-ui) says.

**This package is temporary.** ui-sdk ships adapters for React, Vue, Svelte, Solid and web components, but none for Effect UI yet. `@ui-sdk/effect` is an open proposal to ui-sdk, [vercel-labs/ui#1665](https://github.com/vercel-labs/ui/issues/1665), whose code is on the branch `effect-ui-adapter` of the fork [Saissaken/ui](https://github.com/Saissaken/ui). We did not write it and do not keep a version of our own. This package builds it from one commit of that branch. When ui-sdk releases an Effect adapter, pages switch to the published `@ui-sdk/effect` and this package is deleted.

## What is here

| Path | What it is |
| --- | --- |
| `upstream/` | The fork's files at the pinned commit, under the paths they have there, unchanged: `packages/effect` (the adapter and its tests), `packages/core` (its source, and the two test helpers the adapter's tests import), the build scripts both run (`scripts/build`, `scripts/tsgo.mjs`), `tests/perf/budgets.ts` (one adapter test reads it), `tsconfig.base.json` and the `LICENSE`. Nobody edits these files. |
| `pin.json` | The repository, the commit, and every file's git blob id at that commit. |
| `scripts/pin.ts` | Moves the pin (below). `scripts/vendored.ts` lists the copied paths. |
| `tests/pin.test.ts` | `upstream/` is exactly the pinned commit's files: each hashes to its blob id in `pin.json`, and nothing else is there. |
| `example/` | A page outside iii's console: notification settings, ui-sdk's Switch and Select rendered by Effect UI, with their values in two Effect atoms. Its test drives it in happy-dom. |

The branch changes `packages/core` only in its skill docs, so the core here is vercel-labs/ui's own at the branch's merge base. That core is newer than the published `@ui-sdk/core` (`0.1.0-beta.24`) and older than `0.1.0-beta.25`, so it is built from source rather than taken from npm.

## Why the source is copied

The pinned files are committed, not fetched while installing or building:

- CI builds and tests the package without the network, beyond pnpm's own registry install.
- A move of the pin shows every line of third-party code that changed, in the pull request that moves it.
- Nothing in the build depends on the fork still being there.

`pin.json` ties the copy to the commit: `scripts/pin.ts` writes it from `git ls-tree` of the commit it fetched by sha, and `tests/pin.test.ts` checks the copy against it on every run.

## Move the pin

From the repository's root, with a full commit sha of the fork:

```sh
pnpm ui-sdk-effect:pin <sha>
```

It fetches that commit, never a branch, copies the paths in `scripts/vendored.ts` out of it with `git archive`, with no checkout and nothing of it run, and rewrites `upstream/` and `pin.json`. It then installs, builds both packages and runs the adapter's tests and this package's. `--repository <git url>` takes the commit from another repository.

Before committing a new pin, read the diff of `upstream/`. The pinned code reaches outside the page only through features a page turns on:

- the storage helpers (`createLocalStorage`, `createSessionStorage`, `createCookieStorage`) and `.script()`, which returns their inline script;
- a resizable group's `autoSaveId`, which saves its layout in `localStorage`;
- `registerTools`, which hands the page's controls to the browser's agent (WebMCP).

Nothing in the pinned code makes a request of its own, evaluates code or runs a script at install. A new pin that changes that needs a decision before it lands.

## Use it

A page in this workspace depends on `@ui-sdk/effect` and `@ui-sdk/core` as `workspace:*` and imports each component from its entry, such as `@ui-sdk/effect/switch`. The adapter's docs are [ui-sdk.dev/docs/effect](https://ui-sdk.dev/docs/effect) once released; until then they are on the branch, in `apps/docs/content/docs/effect`. `example/src/settings.ts` shows the pattern:

- each atom is shared with `UiAtom.share`;
- the component lists the atoms in `reads` and passes their values in `props` (`checked`, `value`);
- the component's change event (`CheckedChange`, `ValueChange`) becomes a message through `onEmit`;
- `update` writes the atom with `$.run(Shared.set(value))`.

The page mounts with an `AtomRegistry` provided (`example/src/main.ts`), and anything holding that registry reads and sets the same atoms.

A known gap: a popup's `container` prop does nothing, because Effect UI does not move a node out of where its view put it.

## Install, build and test

This package installs on its own, outside the repository's workspace, so the repository's `pnpm install` does not fetch ui-sdk's build and test tools. From this folder:

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm build && pnpm test
```

- `pnpm build` runs upstream's build of both packages into their `dist/`: esbuild for the modules, TypeScript 5.9 for the declarations.
- `pnpm typecheck` runs the adapter's own typecheck with TypeScript 7, and checks the example and this package's scripts.
- `pnpm test` runs `tests/pin.test.ts`, the adapter's own suite and the example's test.
  - The adapter's suite runs on Vitest in happy-dom and in Node for its server-rendering tests. At this pin it has 1414 passing tests, 2 expected failures and 16 skipped.
  - Upstream's Playwright specs need browsers and upstream's whole repository, and are not run here.
- `pnpm build` in `example/` writes the page's bundle to `example/dist/`; open `example/index.html` from a local server to see it.

The repository's lint leaves this folder out. `lint.config.ts` lints this package's own files and leaves `upstream/` as it is.

## Licence

The pinned files are vercel-labs/ui's, under the Apache License 2.0, in `upstream/LICENSE`. `NOTICE` says where they come from and that they are unchanged.
