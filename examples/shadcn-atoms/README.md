# shadcn-atoms

Proof that shadcn's components work with Effect atoms as shadcn ships them, with no adapter per component, and an example of a shadcn registry item of our own, `async-result`. Private: nothing here is published to npm or meant to be installed from.

It is for pages outside iii's console and for apps of one's own. A page in iii's console draws with the same shadcn components, and Dashboard Blocks, through [`console-blocks`](https://github.com/JustYannicc/iii-workers/tree/main/packages/console-blocks), which builds them scoped to the page, and reads its worker through `query` and `action`, as [`iii-effect-ui`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-ui) says; the same atoms drive shadcn's components here.

## What is here

| Path | What it is |
| --- | --- |
| `src/generated/ui/` | shadcn's Select, Switch, Dialog, Skeleton, Alert, Input and Calendar (and Button, which Dialog and Calendar use), exactly as the shadcn CLI wrote them: the `base-nova` style, on `@base-ui/react`. Nobody edits these files. |
| `registry-source/` | The registry items the CLI fetched to write them, from `https://ui.shadcn.com/r/styles/base-nova/<name>.json`, and the base colour it reads (`colors/neutral.json`). |
| `src/components/async-result.tsx` | Ours: an Effect `AsyncResult` through shadcn's Skeleton (no value yet), Alert (the failure's message) and a render prop (the value, kept while it is read again). |
| `registry/` | An example of the [shadcn registry](https://ui.shadcn.com/docs/registry) format holding `async-result`: `registry.json` and its build, `r/`. Nothing here is published or meant to be installed from. |
| `tests/components.test.tsx` | Each shadcn component driven only by `useAtom(atom)`. Setting the atom shows in the component; using the component changes the atom. |
| `tests/form.test.tsx` | The validation boundary: `Schema.toStandardSchemaV1(schema)` into react-hook-form's `standardSchemaResolver`, the pairing shadcn's form docs use. Effect's issues land on the fields; submit gets the decoded value. |
| `tests/async-result.test.tsx` | `async-result` read from an atom with `useAtomValue`. |
| `tests/generated.test.ts` | `src/generated/ui` is the pinned CLI's output from `registry-source/`, byte for byte, with no network. |
| `tests/registry.test.ts` | `registry/r` is what the CLI builds from `registry/registry.json` now. |

## What a new shadcn component costs

Nothing. `useAtom(atom)` returns `[value, set]`: a value and its change, under whatever names the component uses; a DOM event is read in the handler.

Each row is tested in `tests/components.test.tsx`. `useAtom` is `@effect/atom-react`'s, as a page outside iii's console imports it.

| Component | Takes `const [v, set] = useAtom(atom)` as         |
| --------- | ------------------------------------------------- |
| Select    | `value={v} onValueChange={set}`                   |
| Switch    | `checked={v} onCheckedChange={set}`               |
| Dialog    | `open={v} onOpenChange={set}`                     |
| Calendar  | `selected={v} onSelect={set}`                     |
| Input     | `value={v} onChange={(e) => set(e.target.value)}` |

One exception, to Calendar's types rather than to the pair: the generated Calendar is written for TypeScript's defaults and does not typecheck with `exactOptionalPropertyTypes`, so the example's `tsconfig.json` turns that option off for the whole example. A page using Calendar under that option needs the same, or a cast at the call site.

Base UI's and react-day-picker's callbacks pass more arguments after the value (the event details, the day clicked); the setter ignores them. Add the component with the CLI and pass the pair.

## Regenerate the shadcn files

The CLI is pinned here as a devDependency, `shadcn@4.23.1`. From this folder:

```sh
rm -r src/generated
pnpm exec shadcn add select switch dialog skeleton alert --yes
pnpm exec shadcn add input calendar --yes
git diff --exit-code src/generated
```

The CLI fetches the components from shadcn's registry when it runs, so this needs the network, and a diff means shadcn changed a component since these were written, not that we did. The order matters: the CLI keeps `"use client"` in some files and drops it from others depending on it.

`tests/generated.test.ts` runs those same commands against `registry-source/` instead of the network. It proves that `src/generated/ui` is exactly what the pinned CLI writes from `registry-source/`. It does not prove that `registry-source/` is what shadcn serves: that is checked when the pin moves, by fetching the items again (below) and reading the diff, which is empty unless shadcn changed a component. When the CLI version or a component changes, fetch the items again (the CLI reads `REGISTRY_URL`, default `https://ui.shadcn.com/r`, then `styles/<style>/<name>.json` and `colors/<baseColor>.json`):

```sh
for name in alert button calendar dialog input select skeleton switch; do
  curl -fsS "https://ui.shadcn.com/r/styles/base-nova/$name.json" -o "registry-source/styles/base-nova/$name.json"
done
curl -fsS https://ui.shadcn.com/r/colors/neutral.json -o registry-source/colors/neutral.json
```

then regenerate as above and commit both. The CLI rewrites more than the imports (icon placeholders become lucide's icons, the style's `cn-*` marker classes go), which is why the test runs the CLI rather than redoing its rewrite.

`components.json` puts shadcn's `ui` alias at `@/generated/ui`: the repository's linter and formatter skip folders named `generated`, so the CLI's output stays byte for byte as it wrote it. `tsconfig.json` maps `@/components/ui/*` there too, the path shadcn's registry sources import from, and turns `exactOptionalPropertyTypes` off, since Calendar is written for TypeScript's defaults.

`lint.config.ts` is the repository's own configuration, plus ultracite's `shadcn` preset (`@shadcn/lint`) on `src/components` and `tests`: colours are theme tokens, and a component keeps its look in its variants.

## The registry

`registry/registry.json` is an example of the registry format; `registry/r/` is its build. Nothing here is published or meant to be installed from. Change an item, then rebuild with `pnpm registry` (the CLI's `build`); `pnpm test` fails while `registry/r` is stale. The repository's formatter leaves `registry/r` and `registry-source/` as the CLI writes and reads them.

## Install and test

This example installs on its own, outside the repository's workspace, so the repository's `pnpm install` does not fetch shadcn's CLI, jsdom, Tailwind or react-hook-form. Its own `pnpm-workspace.yaml` and `pnpm-lock.yaml` make this folder a workspace of its own; from it:

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm test
```

Nothing of the repository's packages comes in: the example drives shadcn's components with `@effect/atom-react` directly, and takes `effect`, `@effect/atom-react` and React from npm, pinned in its own `pnpm-lock.yaml`. From the repository it reads only `tsconfig.base.json`, which its `tsconfig.json` extends.

The generated files import `cn` from the `cn` package (shadcn's class-name merger, the `cn` dependency the registry items name), not from a `lib/utils.ts` of ours. It is pinned at 0.5.2 in `package.json` and in the example's lockfile.

`pnpm test` runs Vitest on `vitest.config.ts`: TSX and the `@/` paths from `tsconfig.json`, and `tests/setup.ts`, which puts a jsdom window in place before React loads, in each test file's own process. Each test renders with `react-dom/client` inside `act`.
