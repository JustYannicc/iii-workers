# greeter

Greets a name, directly or through a second function, and shows the greeting in a view. Use it to check that an engine accepts a worker, routes a call to it, shows one call chain as one trace, and that an MCP host draws a worker's view.

## Install

After `pnpm install` at the repository root, pack this worker and start the bundle on the scratch engine.

```sh
bundle="$(pnpm pack-worker greeter)"
dir="$(mktemp -d)"
mkdir "$dir/greeter"
tar -xzf "$bundle" -C "$dir/greeter"
pnpm engine --with "$dir/greeter"
```

`greeter::compose` also needs iii's `llm-router` with a provider behind it; the other functions need nothing else.

## Quickstart

```sh
pnpm call greeter::greet '{"name":"Ada"}'
# { "message": "Hello, Ada" }

pnpm call greeter::welcome '{"name":"Ada"}'
# { "message": "Hello, Ada, welcome aboard" }
```

`greeter::welcome` calls `greeter::greet`, so both invocations share one trace, with one wide event for each.

## Configuration

In Compose, the default configuration id is `default-greeter` in the `default` namespace, or `<namespace>-greeter` in another namespace. An explicit `config_name` replaces that id. Outside Compose, the id defaults to `greeter`. Change the active id with `configuration::set` or edit its `config/<id>.yaml` file; the next call uses the new value without a restart. The configuration worker checks every change against the schema below.

| Setting | Default | What it does |
| --- | --- | --- |
| `greeting` | `Hello` | The word `greeter::greet` puts before the name |
| `model` | empty | The model `greeter::compose` asks, an id from `router::models::list`; empty turns it off |

```json
{ "id": "default-greeter", "value": { "greeting": "Hi" } }
```

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `greeter::greet` | A greeting for a name | `BlankName` |
| `greeter::welcome` | A greeting through `greeter::greet`, and a welcome | `BlankName`, `CallFailed` |
| `greeter::shout` | A message in capitals |  |
| `greeter::compose` | A one-line greeting written by the model in the setting `model` | `BlankName`, `NoModel`, `ModelFailed` |

`greeter::shout` puts a message in capitals; only the greeting's view calls it. `BlankName` means the name was empty or only spaces; `CallFailed` means `greeter::greet` failed for another reason (timed out, not running). `greeter::compose` asks the engine's model router (`llm-router`), so the worker holds no key: `NoModel` means the setting `model` is empty, `ModelFailed` that the router or the model failed, named by its `effect/ai` reason.

## Events

| Event | Reports |
| --- | --- |
| `greeter::on-greeted` | Someone was greeted by `greeter::greet`: `event_id`, `name` and `word` |

Observe it to act on a greeting without changing greeter:

```ts
worker.registerFunction("guestbook::on-greeted", async ({ input }) => {
  await sign(input.name);
  return null;
});
worker.observe(
  { function_id: "greeter::on-greeted", capture: ["input"] },
  "guestbook::on-greeted"
);
```

Only greeter calls it, and only while something observes it. Act once per `event_id`, the invocation that made the greeting. A second greeting has its own id even when the words are the same. A failed raise is logged and never retried. An observer that was away misses the greeting. An event a service polls for is shown in [sample-service](https://github.com/JustYannicc/iii-workers/tree/main/workers/sample-service).

## View

`greeter::greet` has a view, `views/greet.html`: MCP hosts that call it through [`mcp-apps`](https://github.com/JustYannicc/iii-workers/tree/main/workers/mcp-apps) at `/mcp/greeter` draw the greeting with a "Shout it" button, which calls `greeter::shout`. `greeter::shout` is marked for views only (`visibility: ["app"]`), so MCP hosts do not offer it to the model; that is a hint, and it refuses nobody (`callers: "any"`, said on purpose). Through `mcp-apps` every call is an agent's, a view's among them: the door asks `agent-guard` and `approval-gate` first, and never offers a `callers: "app"` function, which only the worker and its console page may call. So a function a view calls must be one an agent may call, which is fine for putting a message in capitals. `greeter::ui-read` hands out the view's HTML.

## Console page

A **Greeter** page in iii's console: type a name, see the greeting `greeter::greet` gives it (read again whenever the greeting word changes in iii's settings, wherever it was changed), and welcome the name through `greeter::welcome`. iii's frame holds it (`PageShell`, its header with split and close), and inside it is drawn with Dashboard Blocks from [`console-blocks`](https://github.com/JustYannicc/iii-workers/tree/main/packages/console-blocks): settings sections for the name and the greeting, and the welcome as a form in a sheet. Its state, reads and calls are Effect atoms over the worker's own contracts ([`iii-effect-ui`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-ui)). `pnpm --filter greeter build:ui` builds it into `ui/dist`, which `greeter::ui-content` hands to the console. Its id is `greeter-greeting`, the console's `<worker>-<name>`; a console tab that had it open under its earlier id, `greeter`, shows "Waiting for worker page" until the page is opened again from the list.

When the console moves focus into the active pane, it focuses the column marked `data-autofocus` if the column has mounted. Clicking anywhere in the column also puts focus inside it, so the keys scroll unless a control handles them. A page never takes focus by itself.

## Permissions

`greeter::greet` and `greeter::welcome` are pure, so agents may call them without approval; so may `greeter::shout`, which its view calls through `mcp-apps` as an agent would; `greeter::compose` changes nothing but spends tokens, and is allowed too; so may `greeter::ui-read`, which only hands out the view, and `greeter::ui-content`, which only hands out the console page. Allowing `compose` suits a template; a real worker decides deliberately whether an agent may spend its model's tokens without approval. `greeter::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id), with the name and the greeting word on it.

What `greeter::compose` sends to the model (the prompt with the name in it) and what comes back are kept in the engine's traces by `llm-router`, as every function's input and output are; a worker's `III_DISABLE_TRACE_PAYLOADS` does not reach the router. A worker that sends a person's content to a model says so in its README.

## What this template shows

`pnpm new-worker` copies this folder and drops this section. Each line is a convention in [AGENTS.md](https://github.com/JustYannicc/iii-workers/blob/main/AGENTS.md) or a page it names, and where the template shows it; `pnpm check:worker` holds the ones a script can judge, so a copy starts green. A pull request that changes a convention changes this template, this list and the check with it.

| Convention | Where |
| --- | --- |
| The Settings form shows each field and its help, with a router model picker declared by `chatModels` | `src/settings.ts` |
| A contract: id, typed input and output, typed failures | `src/contracts.ts` (`greet`, `BlankName`) |
| A `title` on every public function: what a person calls it, beginning with a verb; an event's says what happened | `src/contracts.ts` (`greet`, `greeted`) |
| A call that cannot do what was asked says why. A list that has more to give says where to read on. | `NoModel` in `src/compose.ts`, `next_cursor` in `workers/sample-service` |
| A handler in Effect, with its business key on the wide event | `src/greet.ts` (`greetLive`) |
| A call to another function through its contract, its failures passed on typed | `src/greet.ts` (`welcomeLive` calls `greet`) |
| A setting a person changes while the worker runs, read on each call | `src/settings.ts`, read in `src/greet.ts` |
| A view: one HTML file, `view:` on the contract, a function only the view calls (`visibility: ["app"]` hides it from the model, `callers: "any"` says it refuses nobody, since the door is an agent's way in), a function that changes nothing (`readOnly`) | `views/greet.html`, `src/contracts.ts` (`greet`, `shout`) |
| Nothing here acts on who calls it, so no contract says `callerBound`: `shout` says `callers: "any"`, which refuses nobody. A function that refuses callers by name or keeps its caller's name says `callerBound: true`, and approval-gate, which can run a call itself after a person's yes, never holds one; a contract with `callers: "app"`, which none here has, says it by itself | `src/contracts.ts` (`shout`) |
| Contracts other workers and the worker's own pages import, from `iii-effect/contract`, which needs no Node | `package.json` (`exports: ./contracts`), `src/contracts.ts` |
| A page in iii's console: iii's frame, its content in `<PageScroll label="Greeter">` (`iii-effect-ui/react`) directly inside `PageMain` so it scrolls past the pane, Dashboard Blocks and shadcn's components inside it from `console-blocks`, drawn inside the kit's `<Blocks>`, `setup(host)`, built by the kit's `buildConsoleBlocksPage` on iii's own driver (scope, tokens, strict lint), served by `consolePage` | `ui/page.tsx`, `ui/src/page.tsx`, `ui/build.mjs`, `ui/styles.css`, `src/index.ts` |
| A page that [loads when it is opened](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect-ui/README.md#a-page-that-loads-when-it-is-opened): the console runs `page.js` on every visit, so it only registers the page and draws its header; the page itself is a file of its own | `ui/page.tsx` (`pageFromModule`), `ui/page-body.tsx`, `ui/build.mjs` (`pageModules`), `src/index.ts` (`modules`) |
| A form in a sheet whose `open` is an atom, wired through `useAtom`'s pair like any other control; the sheet's portal stays in the page's scope | `ui/src/state.ts` (`welcoming`), `ui/src/page.tsx` (`WelcomeSheet`) |
| A page's state, reads and calls as Effect atoms over the worker's contracts: a read kept current by observing a function (`query`), a call (`action`), a control driven by `useAtom` with no adapter | `ui/src/state.ts`, `ui/src/page.tsx` |
| The last data at once when the person comes back to the page, said to be updating (`LastUpdate`), and cleared when the greeting word changes meanwhile (`forgetOn`) | `ui/page-body.tsx`, `ui/src/page.tsx` (`Age`, `Preview`) |
| A page's state tested without a browser, on an in-memory console client | `tests/page.test.ts` |
| A type check of the worker and its page by tsrs with Effect's diagnostics (`pnpm typecheck workers/<name>`), and by tsc beside it in CI | `package.json` (`typecheck: tsc --noEmit -p tsconfig.json && tsc --noEmit -p ui/tsconfig.json`), `tsconfig.json` (extends the base), `ui/tsconfig.json` (extends `iii-effect-ui/tsconfig.page.json`, iii's console config with `tsconfig.effect.json`); neither sets plugins of its own |
| A function that needs a model asks it through iii's model router with `effect/ai`, the model a setting and no key held. A toolkit for that model takes `preCallHooks` as its gate; the greeter gives its model no tools, so that half is shown in the [adapters README](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect-adapters/README.md#toolgate). The README says the router's traces keep what is sent, and that a real worker decides deliberately whether an agent may spend tokens without approval | `src/compose.ts` (`composeLive`), `src/settings.ts` (`model`), `tests/compose.test.ts`, Observability above |
| An event: a private function the worker calls and others observe, called only while observed, raised with `raise` (through the engine), with an `event_id` from the greeting's own invocation | `src/contracts.ts` (`greeted`), `src/greet.ts`, Events above |
| A dev start that runs only on this worktree's scratch engine (`pnpm engine`): `--import ../../scripts/engine-check.ts` checks `III_URL` on every start and watch restart | `package.json` (`scripts.dev`) |
| Tests on Vitest (`vitest run` on the root's `vitest.config.ts`, `test` from `vitest`, `node:assert/strict`), on `testLayer`, reading the wide events; a test that waits with `waitFor` for what it asserts. A stand-in other workers test against is exported on purpose as a `testing` entry (`src/testing.ts`), which no other file of `src/` imports, so it stays out of the bundle; nothing else under `tests/` is public | `package.json` (`test`), `tests/greet.test.ts` (the last test changes the setting and waits for the new greeting); `greeter` exports no stand-in |
| Every function says whether it changes anything: `readOnly: true` when it changes nothing, else `onBehalf` saying in whose name. One that spends, sends, acts in the physical world or deletes for good what the person cannot get back would be `"spends"`, `"sends"`, `"acts_physically"` or `"deletes_for_good"` and use `person-approval` (`workers/sample-service` shows it); one no single approval bounds (arbitrary code with an account's rights, a whole system's setup, who else may use it) would be `"administers"`, which always refuses for now and no agent reaches; any write whose route is not built yet keeps the mark of what it would be, any of the seven (never `readOnly`), and says why with `refuses`, served by person-approval's `refusing` alone, which `implement` holds; `compose` changes nothing of anyone's, costs the person nothing (the tokens are the deployment's) and reaches nobody else, so it is `"nobody_else"`; one of those whose name sounds like a deletion (`…::remove`) would say why nothing is lost, `keeps: "…"` | `src/contracts.ts` (`welcome`, `compose`) |
| Trace payloads left on, and why, in the line the check reads (`// Trace payloads stay on: <why>`): a name and a greeting hold nothing of a person's. Every other worker imports `iii-effect/private` first (`workers/sample-service`), and `pnpm new-worker` turns this line into that import in the copy. Payloads on or off, `layer()` sends no trace header with a request out, and `pnpm check:worker` refuses what would put one back | `src/index.ts` |
| What it needs to be connected, said in `package.json` and served by `layer()` as `greeter::connections` for the Connections overview: nothing (`[]`) | `package.json` (`connections`), `src/index.ts` (`connections: manifest.connections`) |
| Permissions: pure functions allowed, the reload hook denied, no rule for the event, which is private | `iii-permissions.yaml` |
| A skill in iii's layout | `skills/SKILL.md` |
| A README that is a registry page: Install, Quickstart, Configuration first | this file |
| Lint that keeps tests honest (`@interfere/landmines`): no fixed sleeps, no raised timeouts, the real thing under test | `oxlint.config.ts` at the root; `tests/greet.test.ts` waits with `waitFor` instead of sleeping |
| Ultracite on oxlint with its anti-slop, gdp and react presets: the copy starts with no findings and no counts | `oxlint.config.ts` and `lint-counts.json` at the root |
| A plain name for what it does; a bare noun (`messages`, `calendar`) only for a layer, tagged `layer`, exporting `./backend` and with a worker behind it that imports `<layer>/backend`; a layer with no backend is listed in `layers-without-backend.json` (`pnpm new-worker <noun> "…" --layer`) | `iii.worker.yaml` (`greeter` is not a layer) |
