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
| `query(contract, input, refreshOn?)` | An atom of the function's `AsyncResult`. It calls the function through the contract (input encoded, output decoded, the contract's failures typed) and calls it again whenever one of `refreshOn` runs: a contract, an id, or a full observer source with filters. While it reads again, the last output stays shown (`waiting`). Without `refreshOn`, or on a console that refuses to observe, it reads again when the person comes back to the tab, as iii's `useWorkerLive` does. |
| `action(contract)` | An atom you set with the input to call the function; it holds the last `AsyncResult`. |
| `consoleRuntime` | The atom runtime for anything else: `consoleRuntime.atom(effect)` and `consoleRuntime.fn(...)` run with `IIIWorker`, so `call` and `observe` from `iii-effect/client` work as they do in a worker. |
| `changes(sources)` | The stream `query` uses: a count of the calls of `sources`. |
| `consoleWorker(iii)` | The console tab's engine client (`host.iii`) as an `IIIWorker`. |
| `iii-effect-ui/react`: `ConsolePage`, `useAtom`, `useAtomValue`, `useAtomSet`, `useAtomRefresh`, `useAtomMount` | `ConsolePage` gives the page's atoms the tab's engine client; the hooks are `@effect/atom-react`'s. |
| `iii-effect-ui/testing`: `fakeConsole(answer)` | The console's engine client in memory: answers calls, keeps handlers and observers, and `fire(id)` runs what observes a function. |

## Any component, no adapter

A component that takes a value and a change callback (iii's `Input` and `Select` take `value` and `onChange(next)`; shadcn's take `value` and `onValueChange`, `checked` and `onCheckedChange`, `open` and `onOpenChange`) is driven by `useAtom` as it is: `const [value, set] = useAtom(atom)` hands over exactly that pair. A component that reports a DOM event instead of a value takes `onChange={(event) => set(event.target.checked)}`. Nothing here wraps a component.

[`examples/shadcn-atoms`](https://github.com/JustYannicc/iii-workers/tree/main/examples/shadcn-atoms) proves it on shadcn's own Select, Switch and Dialog, as the shadcn CLI writes them (`base-nova`, on Base UI, as iii's console uses), with tests that hold no adapter. A new shadcn component costs nothing: add it with the CLI and pass it `useAtom`'s pair. A form validates with the same Schema the contract uses: `Schema.toStandardSchemaV1(schema)` goes straight into react-hook-form's `standardSchemaResolver`, or any library that takes a Standard Schema.

What a component of ours adds on top of shadcn's comes as a shadcn registry item, installed with shadcn's own CLI. `async-result` shows a `query` or `action` atom's `AsyncResult` with shadcn's Skeleton and Alert:

```sh
npx shadcn add https://raw.githubusercontent.com/JustYannicc/iii-workers/main/registry/r/async-result.json
```

```tsx
<AsyncResultView result={useAtomValue(accounts)}>
  {(list) => <AccountList accounts={list} />}
</AsyncResultView>
```

The registry is [`registry/registry.json`](https://github.com/JustYannicc/iii-workers/blob/main/registry/registry.json); the example's README says how to add an item and rebuild it.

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

Effect, its Schema and the atoms add about 160 KB gzipped to a page's script; the page's own code is a few KB. iii's console caches it, and it is loaded once per page. Most of it is `effect`'s Schema and runtime, which every page of ours needs anyway; a script shared by all our pages is the next step to pay it once.

## Not here yet

Pages outside iii's console (a sign-in page, an app of one's own) and views an agent shows in a chat are built on [ui-sdk](https://ui-sdk.dev) with the same atoms; they come next.
