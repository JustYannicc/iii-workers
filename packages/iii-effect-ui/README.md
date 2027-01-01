# iii-effect-ui

A worker's page in iii's console, written in Effect. The page sits in iii's own frame (`@iii-dev/console-ui`) and is drawn inside it with Dashboard Blocks from [`console-blocks`](https://github.com/JustYannicc/iii-workers/tree/main/packages/console-blocks), themed by the console's tokens, so it looks and behaves like a page of the console. Its state, reads and calls are Effect atoms (`effect/reactivity`, with `@effect/atom-react`), and it calls its worker's functions with the worker's own contracts, typed failures included.

## Opening Connections from settings

The shared settings form registers with the console through `registerSettings(host, worker, { logo })`. The worker passes its own mark (`logoOf` from `service-logos`), so the form never carries the whole catalogue. **Open Connections** calls `host.panels.open({ pageId: "connect-accounts", context: { worker } })`. The workspace opens or reuses the Connections pane behind Settings, and the form asks the console to close Settings (`requestCloseSettings`, ADE 1.18.1 and later), which checks for unsaved changes first. Where Settings stays open, on an older ADE or because the person keeps their changes, the form says that Connections is open behind it. Once the pane is interactive, Connect selects All, scrolls to the service and focuses its row once per request. A console without the panels API shows a hint to open Connections manually.

## A page in five files

```text
workers/<name>/
  src/index.ts        consolePage(new URL("../ui/dist/", import.meta.url), { modules: ["page-body.js"] })
  ui/build.mjs        buildConsoleBlocksPage({ plugins: [pageModules(…)], root, scope: "<name>" })
  ui/page.tsx         setup(host): host.pages.register({ render: pageFromModule(…) })
  ui/page-body.tsx    <ConsolePage host={host}> around the page, loaded when somebody opens it
  ui/src/state.ts     the atoms: no React, so tests read them directly
  ui/src/page.tsx     iii's frame and Dashboard Blocks, driven by the atoms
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

## A page that loads when it is opened

The console runs every worker's `page.js` on each visit, whichever page the person wants, and Effect with Schema alone is about 180 kB of it. So `page.js` keeps only what must work before anybody opens the page, and loads the page itself then.

- **`ui/page.tsx` stays the script.** It keeps every registration and the work of `setup`: the page, commands, palette entries, cards in the chat. The page's `render` is `pageFromModule(host, "<name>/page-body.js", { title, description, icon, className })` from `iii-effect-ui/page-from-module`, with the path written out and, as `className`, the class the page puts on its `PageShell`, if any. It draws the page's header and close button until the body is there, says when loading failed, with **Try again**, and loads the body once for all panes. Nothing in this file may import the body, nor Effect if it can be helped.
- **`ui/page-body.tsx` is the page.** Its default export takes `PageBodyProps` (the page's props and `host`) and draws `<ConsolePage host={host}>` with the page in it. From ade 1.18.1 on, the console gives its `PageScroll` the keys when it mounts. An older one looks for it only once, so the first time the page is opened, keys such as PageDown work after a click in it.
- **`ui/build.mjs`** adds `pageModules({ modules: { "page-body.tsx": [] }, scope: "<name>" })` from `iii-effect-ui/page-modules` to the build's `plugins`. It builds the body beside `page.js`, writes the body's hash into `page.js` so that an open tab takes a changed body, and fails when a module is in both: it would load twice and keep its state twice. The list names the ones that may be, such as a helper without state.
- **`src/index.ts`** names the file: `consolePage(dist, { modules: ["page-body.js"] })`. Add `page-body.tsx` to `include` in `ui/tsconfig.json`.

`scripts/ui-weight.json` then holds two limits: `pages` for what every visit loads, lowered to what is left, and `opened` for the page with all it loads once open, which starts at the limit the page had before.

## What it gives

| Export | What it is |
| --- | --- |
| `query(contract, input, refreshOn?, options?)` | An atom of the function's `AsyncResult`. It calls the function through the contract (input encoded, output decoded, the contract's failures typed) and calls it again when one of `refreshOn` runs: a contract, an id, a full observer source with filters, or `tabReturn`. It keeps itself current as `live` does. While it reads again, the last output stays shown (`waiting`). Without `refreshOn`, or on a console that refuses to observe, it reads again when the person comes back to the tab, as iii's `useWorkerLive` does. |
| `live(read, refreshOn, options?)` | `query` for a read of your own: an Effect, or several calls as one. See [Staying current](#staying-current). |
| `noAnswer(failure)`, `standingOf(result, visit)`, `visit` | For the last data of an earlier visit: whether a failure says nothing of what the person may see, how what a read shows stands in this visit, and this visit as an atom. See [The last data at once](#the-last-data-at-once). |
| `tabReturn` | A source for `refreshOn`: the person coming back to the tab. For what changes in another tab and no function tells, such as a sign-in another worker runs. |
| `action(contract, options?)` | An atom you set with the input to call the function; it holds the last `AsyncResult`. `options` for both are `call`'s, such as `timeout`; without one, the console's default applies. |
| `callNow(client, contract, input, options?)` | One call, now, as a promise: for code that runs outside an atom's read, such as a flow driven by timers and clicks (the gateway's sign-in). `client` is `get(consoleClient)`; it resolves with the output and rejects with the contract's typed failure or `CallFailed`. Not a registry made for one call: the call settles even after the page closes. |
| `consoleRuntime` | The atom runtime for anything else: `consoleRuntime.atom(effect)` and `consoleRuntime.fn(...)` run with `IIIWorker`, so `call` and `observe` from `iii-effect/client` work as they do in a worker. |
| `changes(sources, options?)` | A stream that counts the calls of `sources`, at most once a second and held while the tab is hidden. For something other than a read that must follow them; it says nothing of a lost connection, so a read belongs in `live`. |
| `events(contract)` | Each call of the contract's function, as what it returned (an event function returns its event), decoded by the contract's output, which is what the console hands an observer: for a page that reacts to the call itself, not only reads again. Fold it into an atom with `consoleRuntime.atom((get) => events(contract).pipe(Stream.runForEach(...)))`; a stream atom keeps only the last of a burst. On a console that refuses to observe it emits nothing. |
| `connectionState`, `connected` | Atoms of the console tab's own connection to the engine: `connectionState` is the browser SDK's state (`"disconnected"`, `"connecting"`, `"connected"`, `"reconnecting"` or `"failed"`, decoded with `ConnectionStates`), `undefined` while it is not known (before the console says anything, after a value that is none of the five, on a console without `addConnectionStateListener`); `connected` is true for `"connected"` alone. |
| `requireConnected` | `Effect<void, ConsoleNotConnected, AtomRegistry>`: succeeds while `connected`, fails at once otherwise, carrying the state. A write that must not go out late runs it before anything else, in a `consoleRuntime.fn`: the console's client holds a call made while it is disconnected and sends it once it is back, after the caller's timeout gave up, so a pasted key could reach the engine long after the person did. See [Writes that must not go out late](#writes-that-must-not-go-out-late). |
| `consoleWorker(iii)` | The console tab's engine client (`host.iii`) as an `IIIWorker`. |
| `PageInputError` | A `CallFailed` whose `message` the page can show for rejected input. The console supplies the words whether the page caught the problem before sending or the worker refused the call. A page with its own failure messages can check `failure instanceof PageInputError` first. |
| `failureOf(result)` | The typed failure an `AsyncResult` holds, or `undefined`: what a page words for the person, by class (`error instanceof SignInRequired`). |
| `iii-effect-ui/tsconfig.page.json` | The one tsconfig a page extends: `{ "extends": "iii-effect-ui/tsconfig.page.json", "include": ["page.tsx", "page-body.tsx", "src"] }` in `ui/tsconfig.json`. |
| `iii-effect-ui/react`: `ConsolePage`, `PageScroll`, `bring`, `LastUpdate`, `useStanding`, `useAtom`, `useAtomValue`, `useAtomSet`, `useAtomRefresh`, `useAtomMount` | `ConsolePage` gives the page's atoms the tab's engine client. Put `<PageScroll label={title}>` directly inside iii's `PageMain` so the content can scroll. Use the header title to name the section for screen readers. When the console moves focus into the active pane, it focuses the column marked `data-autofocus` if the column has mounted. Clicking anywhere in the column also puts focus inside it, so the keys scroll unless a control handles them. A page never takes focus by itself. To take the person to a row, call `bring(element, "center")` (or `"start"`), never `scrollIntoView`: that also scrolls the console's own boxes, which clip and which nobody can scroll back. `bring` scrolls the nearest box a person can scroll and nothing else. `LastUpdate` says that the data is being updated, or how old it is, and `useStanding` whether a button may act on it: see [The last data at once](#the-last-data-at-once). The other hooks are `@effect/atom-react`'s. |
| `iii-effect-ui/react`: `useUnsaved(setDirty, unsaved)` | While the page holds something a person typed and did not send, the console asks before it closes the pane, its workspace or the tab. `setDirty` is among the props the page is given. Say `false` again once it was sent; leaving the page does so by itself. It does not ask when the person switches to another workspace, which leaves the page too, nor on a page opened alone (`#/worker/…`). |
| `iii-effect-ui/react`: `Private`, `confirmPrivate`, `usePrivateQuestion`, `useBroadcasting` | `<Private value={account.email} what="email" />` covers a personal detail: an email, an account's number. Pointing at it shows it; a tap, a click or Enter keeps it shown until the next one. While covered it is nowhere in the page, not in a tooltip or a copied row either, and on a console that sets `<html data-broadcast>` (a stream, a shared screen) nothing shows it. Every cover looks the same: keep something readable beside it that tells two rows apart, and pass `of={name}` for a screen reader. An email takes `room="long"`, so that a long one doesn't grow the box under the pointer. A question before something is removed names what it is about: ask it with `confirmPrivate(confirm, (live) => ({ title, … }))`, which says whether it has to do so without the detail, and asks anew when that changes while it is open. A yes doesn't count when its press began before the new text had been on screen for a second: it was meant for the text before. A question the page draws itself goes by `usePrivateQuestion()`: `live` says the same for its text and changes while it is open, and `wasRead()`, asked in the click on its yes, whether that press counts. A page that shows details openly everywhere but on a shared screen asks `useBroadcasting()`, which draws it anew when that changes, and uses `Private` only then. |
| `iii-effect-ui/page-from-module`: `pageFromModule`; `iii-effect-ui/page-modules`: `pageModules` | The script's and the build's part of [a page that loads when it is opened](#a-page-that-loads-when-it-is-opened). |
| `iii-effect-ui/unused-contracts`: `unusedContracts` | For the `plugins` of `ui/build.mjs`: leaves the contracts the page never uses out of it, for a worker with many functions. `workers/connect` uses it. |
| `iii-effect-ui/testing`: `fakeImports(load)` | The host's `importModule` in memory, for a page that loads its body: `load` answers with the module of a path, or fails. |
| `iii-effect-ui/testing`: `fakeConsole(answer, connection?)` | The console's engine client in memory: answers calls, keeps handlers and observers, and `fire(id, payload?)` runs what observes a function, handing it `payload`. Its connection is `"connected"` unless `connection.state` says otherwise (any value, to test decoding), handed to a listener when it subscribes as the browser SDK does (`firesOnSubscribe: false` holds it back); `connection(state)` changes it and tells every listener. |

## Staying current

A page shows what changes elsewhere without a reload, and what it asks of the engine does not grow with how much changes. `query` and `live` do this:

- **A burst is two reads.** The first change is read at once, and all others within the next second together after it.
- **One read at a time.** A change that comes during a read waits for it and is read after. A read slower than the changes still ends, so the page never stands still while things keep changing.
- **Nothing is lost between two reads.** What a query observes stays observed for as long as it is mounted. Make the atom that observes once, at module level: one made inside another atom's read is taken off and put back on every read, and a change in between is never heard.
- **A lost connection is a change.** The engine tells an observer that is away nothing, then or later. The page reads again when the tab's connection is back, and once more two seconds later, when the engine hears again what the tab observes.
- **A hidden tab reads nothing.** If something changed meanwhile, it reads once when it is shown.
- **A read that fails is made again.** After five seconds, then ten, twenty and every thirty, while the tab is shown. A tab is often back before the worker it asks: after a reconnect the last answer stays shown, `waiting`, while the first few reads fail (about a quarter of a minute when each fails at once), and then the failure is, with the last answer beside it. A failure the contract types is an answer: it is shown at once, and asked about again only when the query's `unavailable` names it (below), or after a reconnect, when it may mean "not up yet". `live` takes `complete` for an answer that can lack a part, such as one row of many that did not answer in time: it is shown, and asked for again the same way.

A page with a pace of its own says `{ paced: false }` in the options: each change is read at once, and only a read that failed after a reconnect is made again. The gateway's page does, which clears a figure the moment it may be old and reads every minute by itself.

Refreshing the atom (`useAtomRefresh`, `registry.refresh`) reads at once, whatever the pace. A function that takes a secret says `observable: false`, and the engine refuses its observers: raise an event for what it changed, and name that in `refreshOn`. A page that names the contract of such a function among what it observes fails its own tests there, as soon as they import `iii-effect-ui/testing`; one that runs all the same says so once in the browser's log and observes the rest. Name it in `outdatedBy` instead when its call changes the answer. Only a contract says so: a function named by its id alone isn't checked.

## The last data at once

The console takes a page away when the person leaves it, and its atoms end with it: what was typed, every timer, a sign-in under way. What its reads last answered stays in the tab's memory for an hour after the visit that read it, by the clock, so a night with the computer asleep counts, and looking at an old answer does not make it younger. The next visit shows it at once and takes the fresh answer in when it is there. Nothing is written to the browser's storage, and a reload starts empty.

```tsx
const result = useAtomValue(words);
const last = AsyncResult.value(result); // also behind a failure, unlike AsyncResult.isSuccess
const { kind } = useStanding(result);

<PageScroll label="Words">
  <LastUpdate onRetry={useAtomRefresh(words)} result={result} />…
  <Button disabled={kind !== "fresh"}>Remove</Button>
</PageScroll>;
```

- **Old data never looks live.** It is `waiting` and dated when it was read. `LastUpdate` says "Updating…" until the fresh answer is there, and how old the data is, with **Try again**, when none could be had. Put it first in `PageScroll`; a page with a line of its own about reading says it there.
- **A button that changes something acts only on this visit's answer.** `useStanding(result).kind` is `"fresh"` from the first answer of the visit on, later re-reads included. It is `"updating"` or `"not_updated"` (with `at`) for older data, and for data whose last read failed. A part of the page that was closed and is opened again shows what is remembered as older data too, until it is read again.
- **A refusal clears it,** for this visit and the next: a call the rules or the engine refuse, and every typed failure of the function, one this page cannot read included, unless `unavailable` names it: `{ unavailable: (failure) => noAnswer(failure) || failure instanceof StoreAway }`. Given `unavailable`, it alone decides. `noAnswer` is any other failed call: it took too long, its worker is away or crashed, or its answer cannot be read. None of these says what the person may see, so the last answer stays, dated.
- **What a call may have changed does not come back.** When one of a read's `refreshOn` is called from the tab, or heard of while the page is open, an answer from before it is not shown on the next visit, whether or not the page stayed to read again. `outdatedBy` names the calls it cannot observe or need not read again on: a write whose event it reads on, a function that takes a pasted secret, or one that opens a sign-in that ends later. While the page is closed nothing is heard, so what changes elsewhere is shown as it was, dated, until the fresh answer is there; where that is not good enough (an account another tab removed), `<ConsolePage outdateOn={…}>` names the functions to listen for all the same, each one a read's `refreshOn` or `outdatedBy` names. While the page is open it is the read's `refreshOn` that counts: a function only `outdatedBy` names is then not heard from elsewhere, so what it changes needs an event the read observes. Within a visit the page goes on showing its answer, dated, when the read after a change gets none; `keepOutdated: false` takes it away, for a figure that says nothing once the change was made.
- **What a setting points elsewhere is dropped.** `<ConsolePage forgetOn={POINTS_ELSEWHERE} host={host}>`, with `const POINTS_ELSEWHERE = [configChangeId("words")]`, clears everything when one of these runs: what the page keeps, also while it is closed, and what it shows, until each read is made again.
- **A page open twice.** iii's console can show a page in two panes at once. Each copy has a store of its own, so what one began the other doesn't know. `<ConsolePage host={host} together={TOGETHER}>`, with `const TOGETHER = { staysWhile: underWay }`, gives all open copies in the tab one store, and it goes on without a copy while the atom `underWay` is true, fifteen minutes at most: a sign-in begun on a page that was closed is then still the same one when it is opened again. What a component keeps in its own state, such as a form being filled in, stays each copy's own.
- **What is kept.** `query` keeps its answers, except where the contract says `observable: false` or the input is read from other atoms, which may hold what the person typed: `remember: true` keeps those too, where neither holds a secret. `remember: false` keeps nothing, and a `returnsCredential` answer is never kept. `live` keeps nothing unless it is given a name, with everything the answer depends on in it: `{ remember: (get) => `words ${get(language)}` }`. A read that can carry a sign-in's link, code or state is never given one. `<ConsolePage remember={false}>` keeps nothing of a page.

A test opens a page twice on one `fakeConsole` with the second visit's answers held back: [`browser/last-data.test.tsx`](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect-ui/browser/last-data.test.tsx) does it for the workers' pages.

## Writes that must not go out late

The console's client (the browser SDK) queues a call made while its connection is down and sends it once it is back, even after the caller's timeout has given up on it. A write that carries something a person pasted checks the connection first and is refused at once, sending and taking nothing:

```ts
export const saveKey = consoleRuntime.fn<{ readonly key: PastedOnce }>()(
  ({ key }) =>
    requireConnected.pipe(
      // Not connected: say so, and leave the pasted key where it is for the next press.
      Effect.andThen(() => call(linkKey, { key: takeOnce(key) }))
    )
);
```

The state comes from the console's `addConnectionStateListener`, which `@iii-dev/console-ui` types as `unknown` and the browser SDK as its five states, fired once when a listener subscribes. Anything else, and anything before the first state, counts as not connected; nothing here assumes the connection is up.

## Any component, no adapter

`const [value, set] = useAtom(atom)` hands over a value and its change, which a component takes under whatever names it uses: iii's `Input` and `Select` take `value={value} onChange={set}`. A component that reports a DOM event instead of a value reads it in the handler: `onChange={(event) => set(event.target.checked)}`. Nothing here wraps a component, so a new one costs nothing to use.

A page in iii's console draws with shadcn's components and Dashboard Blocks from `console-blocks`, inside iii's frame, and reads and calls its worker with `query` and `action`, as above: `open={v} onOpenChange={set}` drives greeter's sheet. Outside the console, the same atoms drive shadcn's components in apps of one's own. [`examples/shadcn-atoms`](https://github.com/JustYannicc/iii-workers/tree/main/examples/shadcn-atoms) proves that on shadcn's Select, Switch, Dialog, Input and Calendar as the shadcn CLI writes them (`base-nova`, on Base UI): `value`/`onValueChange`, `checked`/`onCheckedChange`, `open`/`onOpenChange` and `selected`/`onSelect` take the pair as it is, and Input's `onChange` reads `event.target.value`. A form there validates with the same Schema a contract uses: `Schema.toStandardSchemaV1(schema)` goes into react-hook-form's `standardSchemaResolver`, or any library that takes a Standard Schema. It also holds an example of a shadcn registry item, `async-result` (a `query` atom's `AsyncResult` through shadcn's Skeleton and Alert), which is not published.

A page outside the console that renders with Effect UI (`effect/ui`) rather than React uses ui-sdk's headless components through [`packages/ui-sdk-effect`](https://github.com/JustYannicc/iii-workers/tree/main/packages/ui-sdk-effect). It builds `@ui-sdk/effect`, an adapter proposed to ui-sdk and not yet released, from one pinned commit, until ui-sdk releases its own. A component's value comes from an atom shared with `UiAtom.share` and read in the component's `reads`, and its change event writes the atom back. Its example drives a Switch and a Select that way.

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

The other way round, any worker can call the functions a page calls: the engine names a console tab's calls `browser:<random>`, and nothing marks which worker's page made them. A function only the page (or the worker's views) calls says `callers: "app"` on its contract, and its worker refuses other workers, agents' sessions and `iii call`, though not another worker's page, which calls under the same tab's `browser:` name; `private: true` would refuse the page too. [`iii-effect`'s README](../iii-effect/README.md#who-may-call-it) has the measured table.

## Check scrolling in Chrome

Run `pnpm --filter iii-effect-ui test:browser` from the workspace root. The package's `test` script runs this after the unit tests. Vitest Browser Mode uses Playwright with the installed Google Chrome executable. On Linux it looks for `/usr/bin/google-chrome`, on macOS in Applications and on Windows in Program Files. For another location, set `CHROME_PATH` to the executable, including for Chrome for Testing. A missing executable fails during configuration. The tests never download a browser.

Each case starts with the final row below a 420px-high pane. At both 1440px and 390px wide, a wheel scroll and the End key must each bring that row fully into view from the top. The test checks that the column scrolled and that the row receives pointer hits. For the keyboard case the host focuses the pane's `data-autofocus` element, as the console does when it activates a pane.

A link to a setting is tested the same way, in a scrolling column inside a pane that clips: the setting takes focus in the middle of the column, or as near as the column's ends allow, and the pane stays where it is.

The tests mount `PageScroll` alone and through the Captures and Sample Service page registrations. An in-memory client supplies rows. The test host supplies the clipping console frame because the console provides it at runtime. This checks the page sources and scroll behavior offline. It does not start an engine or exercise the deployed console, its focus timing or the complete compiled theme.
