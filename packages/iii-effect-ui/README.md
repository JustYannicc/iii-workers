# iii-effect-ui

A worker's page in iii's console, written in Effect. The page is drawn with iii's own components (`@iii-dev/console-ui`), so it looks and behaves like every other page in the console. Its state, reads and calls are Effect atoms (`effect/reactivity`, with `@effect/atom-react`), and it calls its worker's functions with the worker's own contracts, typed failures included.

## A page in four files

```text
workers/<name>/
  src/index.ts        consolePage(new URL("../ui/dist/", import.meta.url)) beside serve(...)
  ui/build.mjs        buildWorkerUi({ lint: { strict: true }, root, scope: "<name>" })
  ui/page.tsx         setup(host): host.pages.register({ render: … <ConsolePage host={host}> … })
  ui/src/state.ts     the atoms: no React, so tests read them directly
  ui/src/page.tsx     iii's components, driven by the atoms
```

`workers/greeter/ui` is the complete example, and `pnpm new-worker` copies it.

```ts
// ui/src/state.ts
import { Atom } from "effect/reactivity";
import { action, query } from "iii-effect-ui";

import { list, remove } from "../../src/contracts.ts";

/** The filter typed on the page. */
export const filter = Atom.make("");
/** The accounts: read now, and again whenever remove runs, in this tab or anywhere else. */
export const accounts = query(list, {}, [remove]);
/** Removing one, when the person asks. */
export const removeAccount = action(remove);
```

```tsx
// ui/src/page.tsx
const [text, setText] = useAtom(filter);
const result = useAtomValue(accounts); // AsyncResult<output, typed failures | CallFailed>
const [removing, removeOne] = useAtom(removeAccount);

<Input value={text} onChange={setText} />;
<Button disabled={removing.waiting} onClick={() => removeOne({ index })}>
  Remove
</Button>;
```

## What it gives

| Export | What it is |
| --- | --- |
| `query(contract, input, refreshOn?, options?)` | An atom of the function's `AsyncResult`. It calls the function through the contract (input encoded, output decoded, the contract's failures typed) and calls it again whenever one of `refreshOn` runs: a contract, an id, or a full observer source with filters. While it reads again, the last output stays shown (`waiting`). Without `refreshOn`, or on a console that refuses to observe, it reads again when the person comes back to the tab, as iii's `useWorkerLive` does. |
| `action(contract, options?)` | An atom you set with the input to call the function; it holds the last `AsyncResult`. `options` for both are `call`'s, such as `timeout`; without one, the console's default applies. |
| `consoleRuntime` | The atom runtime for anything else: `consoleRuntime.atom(effect)` and `consoleRuntime.fn(...)` run with `IIIWorker`, so `call` and `observe` from `iii-effect/client` work as they do in a worker. |
| `changes(sources)` | The stream `query` uses: a count of the calls of `sources`. |
| `events(contract)` | Each call of the contract's function, as what it returned (an event function returns its event), decoded by the contract's output, which is what the console hands an observer: for a page that reacts to the call itself, not only reads again. Fold it into an atom with `consoleRuntime.atom((get) => events(contract).pipe(Stream.runForEach(...)))`; a stream atom keeps only the last of a burst. On a console that refuses to observe it emits nothing. |
| `consoleWorker(iii)` | The console tab's engine client (`host.iii`) as an `IIIWorker`. |
| `failureOf(result)` | The typed failure an `AsyncResult` holds, or `undefined`: what a page words for the person, by class (`error instanceof SignInRequired`). |
| `iii-effect-ui/tsconfig.page.json` | The one tsconfig a page extends: `{ "extends": "iii-effect-ui/tsconfig.page.json", "include": ["page.tsx", "src"] }` in `ui/tsconfig.json`. |
| `iii-effect-ui/react`: `ConsolePage`, `useAtom`, `useAtomValue`, `useAtomSet`, `useAtomRefresh`, `useAtomMount` | `ConsolePage` gives the page's atoms the tab's engine client; the hooks are `@effect/atom-react`'s. |
| `iii-effect-ui/testing`: `fakeConsole(answer)` | The console's engine client in memory: answers calls, keeps handlers and observers, and `fire(id, payload?)` runs what observes a function, handing it `payload`. |

## Any component, no adapter

A component that takes a value and a change callback (iii's `Input` and `Select` take `value` and `onChange(next)`; shadcn's take `value` and `onValueChange`, `open` and `onOpenChange`) is driven by `useAtom` as it is: `const [value, set] = useAtom(atom)` hands over exactly that pair. A component that reports a DOM event (`Switch`, `Checkbox`) takes `onChange={(event) => set(event.target.checked)}`. Nothing here wraps a component, so a new component, ours or iii's or shadcn's, costs nothing to use.

## Testing

Read the atoms on an `AtomRegistry` holding a `fakeConsole`:

```ts
const console = fakeConsole(async (id, payload) => ({ message: "Hello, Ada" }));
const registry = AtomRegistry.make({
  initialValues: [[consoleClient, console.iii]],
});
registry.mount(accounts);
await Effect.runPromise(AtomRegistry.getResult(registry, accounts));
await console.fire("<name>::remove"); // the query reads again
```

A worker's contracts must bundle for a browser for its page to import them: `pnpm check:worker` checks that for every worker with a `ui/`.

## What it costs

The greeter's page is 64 KB gzipped: Effect's runtime, Schema and atoms, and a few KB of its own. That holds only while everything the page reaches imports Effect's modules (`import * as Schema from "effect/Schema"`) and not a barrel (`import { Schema } from "effect"`): esbuild keeps every module a barrel re-exports whole ([evanw/esbuild#1420](https://github.com/evanw/esbuild/issues/1420)), which put the same page at 168 KB. `pnpm check:worker` names a file of a page that reaches a barrel; `node scripts/effect-imports.ts <file>…` moves its imports.

## Scope

It covers pages in iii's console. The atoms, `query` and `action` need only an `IIIWorker`, which `consoleWorker` provides there.

A page can call any function by id: `consoleWorker` passes every call to the console tab's client, as iii's own pages do, so a page keeps to its own worker's functions by convention. Scoping a page to its worker would be the console's change.
