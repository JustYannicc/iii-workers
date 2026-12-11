# sample-service

Sample Service's items as functions on the engine, for any Sample Service account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

This is the template `pnpm new-service` copies: a service that takes an API key, with a function that reads and one that spends (an order, which runs only on a person's approval of exactly that call).

The worker holds no key and has no settings. It tells connect how Sample Service is reached, and sends every request through `connect::request`, which adds the account's key.

## Install

```sh
iii call compose::add worker=sample-service worker=connect
```

## Quickstart

With an account connected (below):

```sh
iii call sample-service::items::list limit=5
# { "items": [ … ] }
```

## Configuration

No settings: Sample Service accounts are connected through `connect`. With both workers running, put the key in the engine's secret store and allow `connect` to read it. Then open `<public_url>/connect`, give the account a name and the key's place, such as `secret://SAMPLE_SERVICE_KEY`, and press **Link Sample Service key**. The key itself is never typed on the page or into a chat.

An agent can link one the same way:

```sh
iii call connect::accounts::link service=sample-service secret=secret://SAMPLE_SERVICE_KEY
```

## Functions

Every function takes `account`, the name of a connected Sample Service account, and uses the default account without it.

| Function | Does |
| --- | --- |
| `sample-service::items::list` | The account's items |
| `sample-service::orders::place` | Orders an item for the total the person approves, once, after the person approves exactly that call |

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Sample Service account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Sample Service refused the key, or the key is gone from the secret store | A person links a working key |
| `ServiceUnavailable` | Sample Service or connect could not be reached | Try again later. For an order, the person's approval was used up and nothing was ordered: ask the person again |
| `ServiceRefused` | Sample Service answered with an error | Read its `reason` |
| `UnexpectedAnswer` | Sample Service answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `NeedsPersonApproval` | No person approved exactly this order, the approval was already used, or the arguments changed | Ask again with the arguments the person should approve |

## Console page

A **Sample Service** page in iii's console lists the default account's items. When connect has no account for it, or the account must sign in again, the page says so and links to connect's sign-in. It is drawn with iii's own components (`@iii-dev/console-ui`); its data is an Effect atom over `sample-service::items::list`'s contract ([`iii-effect-ui`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-ui)). `pnpm --filter sample-service build:ui` builds it into `ui/dist`, which `sample-service::ui-content` hands to the console.

The page calls `sample-service::items::list` and nothing else, and carries no other worker's contracts: its contracts take connect's failures and the account field from `connect/service-contract`, so the built page holds one function id, its own (190 KB, 65 KB gzipped). A service's page calls its own worker's functions only, never `connect::request` nor anything that hands out a credential. The sign-in link is checked with connect's `whyNotOpen` (`connect/sign-in-link`) before it is shown, as connect's Accounts page checks its own: https, or the machine itself.

## Permissions

`sample-service::items::list` only reads, so agents may call it without approval; so may `sample-service::ui-content`, which only hands out the console page.

`sample-service::orders::place` spends the person's money. Put it in the deployment's approval-gate `always_ask`, so an agent's call of it waits for the person in every mode; the handler then runs only on the receipt the gate keeps for that person's allow of exactly those arguments, once ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)). An "always allow" grant, an allow rule or mode `full` leaves no receipt, so the order is refused. The total is one of its arguments, so the person approves how much as well, and the service refuses an order that would cost anything else. `sample-service::orders::place::describe` tells the person deciding what the order would do: what, which account, how much; it changes nothing. A price that can move between asking and ordering wants a quote first: `quotes` in `person-approval` keeps one, and `workers/migros` uses it.

## Files

| File               | For                                               |
| ------------------ | ------------------------------------------------- |
| `src/service.ts`   | How Sample Service is reached and whose a key is  |
| `src/contracts.ts` | The functions' contracts and the shape of an item |
| `src/functions.ts` | The handlers                                      |
| `tests/`           | The handlers against a stand-in for connect       |
| `ui/`              | The console page                                  |

## What this template shows

`pnpm new-service` copies this folder and drops this section. Each line is a convention in [AGENTS.md](https://github.com/JustYannicc/iii-workers/blob/main/AGENTS.md) for a service worker, and where the template shows it; `pnpm check:worker` holds the ones a script can judge. A pull request that changes a convention changes this template, this list and the check with it.

| Convention | Where |
| --- | --- |
| A service described once for connect: its address, how it signs in, whose a key is | `src/service.ts` |
| A secret by reference: a person picks the key's `secret://` place on connect's page; no key is ever pasted or held here | `src/service.ts`, Configuration above |
| One request through connect per function, decoded with the contract's schema | `src/functions.ts` |
| Numbers as `Schema.Int` with bounds, an optional `account` that defaults | `src/contracts.ts` |
| Typed failures shared with connect (`ServiceRefused`, …) and the `account` field, from `connect/service-contract`, so the contracts and the page carry nothing of connect that runs | `src/contracts.ts` (`named`, `serviceContract`) |
| `defineFunction` from `iii-effect/contract`, which needs no Node | `src/contracts.ts` |
| A service that is a layer's backend imports `<layer>/backend` and serves each id `backendContracts("<its name>")` names, which `pnpm check:worker` holds it to (`workers/withings` behind `health`) | Sample Service sits behind no layer |
| A function that spends, sends or acts in the physical world is marked `onBehalf` (`"spends"`, `"sends"`, `"acts_physically"`) and runs only on a person's approval of exactly that call, asked before its handler does anything but log, once, with the amount among its arguments, and says what it would do and for how much. One whose route is not built yet says why with `refuses: "…"` and is served by `refusing(<contract>, …)` from `person-approval`, which answers its refusal before asking anyone; it keeps the rest. A function that changes nothing is `readOnly: true`; every other says in whose name (`onBehalf`; `"nobody_else"` when it changes only the person's own things or the worker's own state, costs nothing and reaches nobody else) | `placeOrder` and `listItems` in `src/contracts.ts`, `src/functions.ts` |
| What the function learned on the wide event, beside the account connect's kit records | `src/functions.ts` |
| Trace payloads off: a person's data stays out of the engine's traces | `src/index.ts` |
| Tests against `connect/testing` and `person-approval/testing`, the stand-ins connect and person-approval export on purpose as their `testing` entries: what is sent, what comes back, and what a person approved | `tests/functions.test.ts` |
| A page in iii's console reading a function through its contract, a connect failure shown with its sign-in link | `ui/page.tsx`, `ui/src/state.ts`, `ui/src/page.tsx`, `tests/page.test.ts` |
| Permissions: reads allowed, writes left to approval | `iii-permissions.yaml` |
| A skill in iii's layout, and a README that is a registry page | `skills/SKILL.md`, this file |
| A function that needs a model asks it through iii's model router with `effect/ai`, holding no vendor key: a service worker adds it as `workers/greeter` does (`src/compose.ts`), not through the service's own sign-in. The router's traces keep what is sent, whatever this worker's `III_DISABLE_TRACE_PAYLOADS`: a service worker that sends a person's content to a model says so in its README, and decides deliberately whether an agent may spend tokens without approval | `workers/greeter` |
| Lint that keeps tests honest (`@interfere/landmines`): the real handler under test, behind a stand-in for connect only | `oxlint.config.ts` at the root; `tests/functions.test.ts` |
| Ultracite on oxlint with its anti-slop and gdp presets: inputs parsed with Schema, no assertions; the copy starts with no findings and no counts | `oxlint.config.ts` and `lint-counts.json` at the root |
