# A worker's page in iii's console

## The page

**What a person manages is a page in iii's console, drawn with Dashboard Blocks and built by iii's driver.** A worker's `ui/` holds it: `page.tsx` registers it with `setup(host)`; iii's `PageShell` and `PageHeader` (`@iii-dev/console-ui`) are its frame, the console's split and close included.

## Scrolling and focus

Put `<PageScroll label={title}>` from `iii-effect-ui/react` directly inside iii's `PageMain` and use the header title as its label. When the console moves focus into the active pane, it focuses the column marked `data-autofocus` if the column has mounted. Clicking anywhere in the column also puts focus inside it, so the keys scroll unless a control handles them. A page never takes focus by itself.

## What it is drawn with

Everything inside it is drawn with the free Dashboard Blocks and the shadcn components under them from [`console-blocks`](../packages/console-blocks) (`console-blocks/blocks/*`, `console-blocks/ui/*`; a service's logo from `service-logos`), never a look of our own, inside the kit's `<Blocks>` (`console-blocks/react`): the kit's rules reach only there, so they leave what the console draws in the page's scope (its frame, the worker's settings form) as the console styles it. Only the free blocks are in this repository, which is public: never a Pro one.

## The build

`ui/build.mjs` builds it with the kit's `buildConsoleBlocksPage`, which is iii's `buildWorkerUi` with the kit's sheet compiled for the page's class names, every rule under the page's `[data-iii-ui]`, shadcn's colours drawn from the console's tokens, and iii's checks as they stand: every rule scoped, every token known, and the page's own files linted strictly but for `tailwind-in-worker`. The blocks themselves are shadcn's and Dashboard Blocks' code as their CLI writes it, which iii's design lint does not read (they draw some icons at 14px, where iii's rules ask 16).

## Loading

The page is served by `consolePage` in `src/index.ts`. A page loads when it is opened, so that a visit to the console does not run it: `page.tsx` only registers it, with `pageFromModule`, and the page is `page-body.tsx` (the package README's [A page that loads when it is opened](../packages/iii-effect-ui/README.md#a-page-that-loads-when-it-is-opened); both templates have one). Gateway's page is still whole. A page drawn only with `@iii-dev/console-ui` still builds with `buildWorkerUi({ lint: { strict: true }, root, scope })`.

## State, reads and calls

A block takes a read's state as `status` and `errorMessage` through `blockState` (`console-blocks/state`). Its state, reads and calls are Effect atoms from `iii-effect-ui`: `query(contract, input, refreshOn)` reads a function and reads it again whenever a function it names runs, `action(contract)` calls one, and `useAtom` drives any control that takes a value and a change callback, with no adapter. Keep atoms in `ui/src/state.ts`, free of React, and test them on `iii-effect-ui/testing`.

## The last data at once

A page shows its last data at once when the person comes back to it: `query` keeps its last answer in the tab's memory, never in the browser's storage. So the page draws `AsyncResult.value(result)`, not only a success, puts `<LastUpdate onRetry={…} result={result} />` (`iii-effect-ui/react`) first in `PageScroll`, locks each button that changes something until `useStanding(result).kind` is `"fresh"`, and names in `unavailable` the typed failures that leave the last answer standing, since every other one clears it. A write the read does not observe goes in `outdatedBy`. A read that can carry a secret, a sign-in's link, code or state, or a person's whole private text says `remember: false`, and a worker whose settings point it at another account or address names `configChangeId("<worker>")` in `ConsolePage`'s `forgetOn`. The package README's [The last data at once](../packages/iii-effect-ui/README.md#the-last-data-at-once) has the rules, and its `browser/last-data.test.tsx` opens each page twice: add yours.

## Who may call what

A function only the page calls says `callers: "app"`, so another worker or an agent's session cannot call it directly. A page calls its own worker's functions only, and carries no other worker's contracts: never `connect::request`, nor anything that hands out a credential (a service's contracts take connect's failures and `account` from `connect/service-contract`). `pnpm check:worker` finds another worker's id written whole in the page's bundle, not one the page builds while it runs: it stops a careless import, and this sentence is the rule.

A service's page shows connect's sign-in link through `whyNotOpen` (`connect/sign-in-link`). The package [README](../packages/iii-effect-ui/README.md) is the reference; `workers/greeter` has a page, and `workers/sample-service` a service's.
