# shadcn-atoms

Proof that shadcn's components work with Effect atoms as shadcn ships them, with no adapter per component, and the home of this repository's own shadcn registry item, `async-result`. Private: nothing here is published to npm.

## What is here

| Path | What it is |
| --- | --- |
| `src/generated/ui/` | shadcn's Select, Switch, Dialog, Skeleton and Alert (and Button, which Dialog uses), exactly as the shadcn CLI wrote them: the `base-nova` style, on `@base-ui/react`, as iii's console uses. Nobody edits these files. |
| `src/components/async-result.tsx` | Ours: an Effect `AsyncResult` through shadcn's Skeleton (no value yet), Alert (the failure's message) and a render prop (the value, kept while it is read again). The registry publishes it. |
| `tests/components.test.tsx` | Each shadcn component driven only by `useAtom(atom)`, its pair passed straight into `value`/`onValueChange`, `checked`/`onCheckedChange`, `open`/`onOpenChange`. Setting the atom shows in the component; clicking the component changes the atom. |
| `tests/form.test.tsx` | The validation boundary: `Schema.toStandardSchemaV1(schema)` into react-hook-form's `standardSchemaResolver`, the pairing shadcn's form docs use. Effect's issues land on the fields; submit gets the decoded value. |
| `tests/async-result.test.tsx` | `async-result` read from an atom with `useAtomValue`. |
| `tests/registry.test.ts` | `registry/r` at the repository root is what the CLI builds from `registry/registry.json` now. |

## What a new shadcn component costs

Nothing. `useAtom(atom)` returns `[value, set]`, and every shadcn component that is controlled takes exactly that pair under its own names. Base UI's callbacks pass a second argument (the event details); the setter ignores it. Add the component with the CLI and pass the pair.

## Regenerate the shadcn files

The CLI is pinned here as a devDependency, `shadcn@4.23.1`. From this folder:

```sh
rm -r src/generated
pnpm exec shadcn add select switch dialog skeleton alert --yes
git diff --exit-code src/generated
```

The CLI fetches the components from shadcn's registry when it runs, so this needs the network, and a diff means shadcn changed a component since these were written, not that we did. `pnpm dlx shadcn@4.23.1 add …` does the same without the install.

`components.json` puts shadcn's `ui` alias at `@/generated/ui`: the repository's linter and formatter skip folders named `generated`, so the CLI's output stays byte for byte as it wrote it, and nothing in the repository's lint configuration names this package. `tsconfig.json` maps `@/components/ui/*` there too, the path shadcn's registry sources import from.

## The registry

`registry/registry.json` at the repository root is a [shadcn registry](https://ui.shadcn.com/docs/registry); `registry/r/` is its build. Install an item into any project that uses shadcn:

```sh
npx shadcn add https://raw.githubusercontent.com/JustYannicc/iii-workers/main/registry/r/async-result.json
```

The CLI adds shadcn's `skeleton` and `alert` in the project's own style, and `effect`. Change an item, then rebuild with `pnpm --filter shadcn-atoms registry` (the CLI's `build`, then the repository's formatter); `pnpm test` fails while `registry/r` is stale.

## Running the tests

`pnpm test` runs `node --test` with two preloads: `tsx`, for TSX and the `@/` paths, and `tests/setup.ts`, which puts a jsdom window in place before React loads. Each test renders with `react-dom/client` inside `act`.

`scheduler` is pinned to the version `iii-effect-ui` uses so both resolve one copy of `@effect/atom-react`: two copies mean two `RegistryContext`s, and a page's hooks would read a registry nobody sets.
