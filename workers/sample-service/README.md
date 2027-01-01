# sample-service

Sample Service's items as functions on the engine, for any Sample Service account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

This is the template `pnpm new-service` copies: a service that takes an API key, with a function that reads, one that spends (an order, which runs only on a person's approval of exactly that call), and an event.

The worker holds no key. It tells connect how Sample Service is reached, and sends every request through `connect::request`, which adds the account's key.

## Install

After `pnpm install` at the repository root, pack Connect and this worker, then start both bundles on the scratch engine.

```sh
connect_bundle="$(pnpm pack-worker connect)"
service_bundle="$(pnpm pack-worker sample-service)"
dir="$(mktemp -d)"
mkdir "$dir/connect" "$dir/sample-service"
tar -xzf "$connect_bundle" -C "$dir/connect"
tar -xzf "$service_bundle" -C "$dir/sample-service"
pnpm engine --with cron --with "$dir/connect" --with "$dir/sample-service"
```

## Quickstart

Check registration without an account with `pnpm call sample-service::connections`. The sample API uses a placeholder address. After adapting it to a real service and connecting an account, list its items.

```sh
pnpm call sample-service::items::list '{"limit":5}'
# { "items": [ … ], "next_cursor": "c1" }
pnpm call sample-service::items::list '{"limit":5,"cursor":"c1"}'
# { "items": [ … ], "next_cursor": null }
```

## Configuration

Three settings for the item event. Compose uses `default-sample-service` in its `default` namespace, or `<namespace>-sample-service` in another namespace, unless `config_name` is set. Outside Compose, the id defaults to `sample-service`. Change the active id with `configuration::set`:

| Setting | Default | Means |
| --- | --- | --- |
| `poll_seconds` | `60` | Seconds between two questions to Sample Service while something observes `sample-service::on-item-changed` (10 to 3600) |
| `event_attempts` | `5` | Looks a change may stay due (its call timed out, or it was sent and its record not saved) before it is passed over with `gave_up` on the poll's wide event (1 to 100) |
| `due_limit` | `1000` | How many item changes may wait to be sent before a look is held: the cursor stays and the poll's wide event says `due_full` until they go out (1 to 100000) |

Open **Connections** in iii's console. Select **Sample Service**, paste the API key in the key field and press **Connect Sample Service**. Keep the API key out of chat and commands.

## Functions

Listing and ordering take `account`, the name of a connected Sample Service account, and use the default account without it.

| Function | Does |
| --- | --- |
| `sample-service::items::list` | One page of the account's items. Pass `next_cursor` back as `cursor` on the same account until it is `null`. `limit` is 1 to 100, default 20. |
| `sample-service::orders::place` | Orders an item for the total the person approves, once, after the person approves exactly that call |

## Events

| Event | Reports |
| --- | --- |
| `sample-service::on-item-changed` | An item created, changed or deleted in any connected account: `account`, `kind`, `item_id`, `at`, `event_id`. Never what the item says: pass `account` to `sample-service::items::list` to read it. |

```ts
worker.registerFunction("inbox::on-item-created", async ({ input }) => {
  await note(input.account, input.item_id);
  return null;
});
worker.observe(
  {
    function_id: "sample-service::on-item-changed",
    filters: {
      "input.account": { $eq: "work" },
      "input.kind": { $eq: "created" },
    },
    capture: ["input"],
  },
  "inbox::on-item-created"
);
```

The service cannot reach an engine on a private network, so the worker asks it what changed since its cursor every `poll_seconds`, only while something observes the event: one request per tick per connected account however many observe, none while nobody does. Each account has its own cursor. Filter on `input.account` to follow one. `sample-service::on-item-changed::poll` is that tick; call it to look now. A refusal doubles that account's wait, up to 30 minutes. When some accounts fail, `looks` says which (`key`) and why (`failed`). A service whose webhooks can reach the engine calls the event from its webhook handler instead, with the same contract.

What a subscriber may rely on, from `changes()` in [`iii-effect-adapters`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-adapters#changes):

- **At least once:** the cursor in `state` moves only after every change of a poll was sent. Act once per `event_id`: the account, item and service's change time, the same in every copy of the worker.
- **In the service's order** within one account's poll.
- **While nothing observes, nothing is lost:** the cursor waits, and the first subscriber back gets what changed. While others observe, one that is away misses what they got.
- **Across restarts** of the worker, a subscriber or the engine it resumes from the cursor. The very first poll only marks where now is.
- **Bounded:** a change whose call the engine refused stays due until it goes out. One whose call timed out, or that was sent and whose record could not be saved, is sent again on at most `event_attempts` looks, then passed over with `gave_up` on the poll's wide event. While `due_limit` or more changes wait, the look is held: the cursor stays, the poll says `due_full`, and they go out from there once the engine takes them.
- **Gone with the account.** The cursor and what is due behind it name the account they were read from, and are deleted from `state` when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts); a rename or a new sign-in deletes nothing.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Sample Service account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Sample Service refused the key, or the key is gone from the secret store | A person links a working key |
| `ServiceUnavailable` | No usable answer from Sample Service or connect | Try a read again later. After a change, look first: it may have been made. An order's approval is used up either way, so ask the person again only once it is clear that nothing was ordered |
| `ServiceRefused` | Sample Service answered with an error | Read its `status` and `code` (`item_not_found`, `out_of_stock`, else `other`); its `reason` is connect's phrase for the status, never the service's words |
| `UnexpectedAnswer` | The answer was unreadable or the page exceeded the requested limit or 100 KB | For a list, try a smaller `limit`. For a change, look before sending it again: it may have happened |
| `NeedsPersonApproval` | No person approved exactly this order, the approval was already used, or the arguments changed | Ask again with the arguments the person should approve |

## Console page

A **Sample Service** page in iii's console shows the first page of the default account's items and says when there are more. When connect has no account for it, or the account must sign in again, the page says so and links to connect's sign-in. iii's frame holds it, and inside it is drawn with Dashboard Blocks from [`console-blocks`](https://github.com/JustYannicc/iii-workers/tree/main/packages/console-blocks): the account as an Integrations row with the service's logo (`service-logos`), its items in a card with loading, empty and error in place. Its data is an Effect atom over `sample-service::items::list`'s contract ([`iii-effect-ui`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-ui)). `pnpm --filter sample-service build:ui` builds it into `ui/dist`, which `sample-service::ui-content` hands to the console.

When the console moves focus into the active pane, it focuses the column marked `data-autofocus` if the column has mounted. Clicking anywhere in the column also puts focus inside it, so the keys scroll unless a control handles them. A page never takes focus by itself.

The page calls `sample-service::items::list` and nothing else, and carries no other worker's contracts: its contracts take connect's failures and the account field from `connect/service-contract`, so the built page holds one function id, its own (275 KB, 99 KB gzipped, and a 45 KB sheet, 5.9 KB gzipped). A service's page calls its own worker's functions only, never `connect::request` nor anything that hands out a credential. The sign-in link is checked with connect's `whyNotOpen` (`connect/sign-in-link`) before it is shown, as connect's Connections page checks its own: https, or the machine itself.

## Permissions

`sample-service::items::list` only reads, so agents may call it without approval; so may `sample-service::ui-content`, which only hands out the console page.

`sample-service::orders::place` spends the person's money. Put it in the deployment's approval-gate `always_ask`, so an agent's call of it waits for the person in every mode; the handler then runs only on the receipt the gate keeps for that person's allow of exactly those arguments, once ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)). An "always allow" grant, an allow rule or mode `full` leaves no receipt, so the order is refused. The total is one of its arguments, so the person approves how much as well, and the service refuses an order that would cost anything else. `sample-service::orders::place::describe` tells the person deciding what the order would do: what, how many, how much and which account; it changes nothing. An item's id with no room in that line is refused, never shortened. A price that can move between asking and ordering wants a quote first: `quotes` in `person-approval` keeps one, and `workers/migros` uses it.

## What this template shows

`pnpm new-service` copies this folder and drops this section. Each line is a convention in [AGENTS.md](https://github.com/JustYannicc/iii-workers/blob/main/AGENTS.md) or a page it names for a service worker, and where the template shows it; `pnpm check:worker` holds the ones a script can judge. A pull request that changes a convention changes this template, this list and the check with it.

| Convention | Where |
| --- | --- |
| The Settings form shows the title, description and current value of each field, even without a page | `src/settings.ts` |
| A service described once for connect: its address, how it signs in, whose a key is | `src/service.ts` |
| What it needs to be connected, said in `package.json` and served by `layer()` for the Connections overview: an account through connect (`"account"`), which `check:worker` requires of a worker that imports `connect/service` | `package.json` (`connections`), `src/index.ts` (`connections: manifest.connections`) |
| The logo its row wears on the Connections page: the vendor's mark in `service-logos`, or its public home page (`vendor_site`), which connect fetches the icon from; `check:worker` fails for a service with neither | `src/service.ts` (`vendor_site`) |
| A secret by reference: a person picks the key's `secret://` place on connect's page; no key is ever pasted or held here | `src/service.ts`, Configuration above |
| Where a person gets what the sign-in asks for, for the Connections page: the key's page and what to do there (`connecting.key_from`); `not_yet` for a service that cannot be connected yet | `src/service.ts` (`connecting`) |
| What the service publishes of its limits (`api.limits`), read by connect from answers the worker gets anyway and shown under **Limits** on the Connections page; `check:worker` fails for a service that does not say | `src/service.ts` (`limits`) |
| A refusal is branched on by its status and the service's machine code, which the description declares (`errors`), never by the service's words; tests assert `refusedWith(failure)` from `connect/testing` | `src/service.ts` (`errors`), `tests/functions.test.ts` |
| A list takes `limit` and `cursor` and says where to read on (`next_cursor`, null at the end). A page without that field or too large to deliver fails the read. | `src/contracts.ts` (`ItemPage`), `src/functions.ts`, `tests/functions.test.ts` |
| One request through connect per function, decoded with the contract's schema | `src/functions.ts` |
| A `title` on every public function: what a person calls it, beginning with a verb; an event's says what happened | `src/contracts.ts` (`listItems`, `itemChanged`) |
| Numbers as `Schema.Int` with bounds, an optional `account` that defaults | `src/contracts.ts` |
| Typed failures shared with connect (`ServiceRefused`, …) and the `account` field, from `connect/service-contract`, so the contracts and the page carry nothing of connect that runs | `src/contracts.ts` (`named`, `serviceContract`) |
| A service's page on console-blocks, its content in `<PageScroll label="Sample Service">` (`iii-effect-ui/react`) directly inside `PageMain` so it scrolls past the pane, drawn inside the kit's `<Blocks>` (the header's Refresh button too): its account as an Integrations row (`ConnectionRow`) with the service's logo from `service-logos` and connect's sign-in link, its data in a card whose loading, empty and error states are the block's own (`blockState`) | `ui/src/page.tsx`, `ui/build.mjs` (`buildConsoleBlocksPage`) |
| `defineFunction` from `iii-effect/contract`, which needs no Node | `src/contracts.ts` |
| A function that spends, sends, acts in the physical world or deletes for good what the person cannot get back is marked `onBehalf` (`"spends"`, `"sends"`, `"acts_physically"`, `"deletes_for_good"`) and runs only on a person's approval of exactly that call, asked before its handler does anything but log, with nothing but taps after the call, once, with the amount among its arguments, and says what it would do and for how much in one line of `asked` (`person-approval/line`). That line holds the function's input: each value says whether it may be shortened (`cut`, `cutSized`) or never (`exact`, `address`), a call without room for the rest is refused, and a test holds every field to it (`unshownFields`). Any write whose route is not built yet is declared as what it would be and says why with `refuses: "…"` (one that asks the person keeps the rest; one that would be `"nobody_else"` once built says so plus `refuses`, never `readOnly`), and is served by `refusing(<contract>, …)` from `person-approval`, which answers its refusal and asks nobody itself; `implement` throws for any other handler of it, so a marked write that refuses every call says `refuses` rather than failing from a helper of the worker's. A write no single approval bounds (arbitrary code with an account's rights, a whole system's setup, who else may use it) is `"administers"`: it always refuses for now, keeps its `NeedsPersonApproval` failure and describe line, and is in agent-guard's `DEFAULT_DENY` and denied first in `iii-permissions.yaml`, since no agent reaches it. A function that changes nothing is `readOnly: true`; every other says in whose name (`onBehalf`; `"nobody_else"` when it changes only the person's own things or the worker's own state, and nothing the person cannot get back, or something shared in a way that can be taken back, costs nothing, reaches nobody and shows nobody anything new; `"sends"` when it cannot tell whom it reaches, `"deletes_for_good"` when it cannot tell whether what it takes comes back), and one of those whose name sounds like a deletion (`…::remove`) says why nothing is lost, `keeps: "…"`; a deletion for good no agent can call says who does, `calledBy: "…"`, and asks nobody | `ordering`, `placeOrder` and `listItems` in `src/contracts.ts`, `src/functions.ts`, `tests/functions.test.ts` |
| A function approval-gate may run itself after the person's yes, for a client outside iii's chats: `requirePersonApproval` takes that call by its receipt, so the contract needs no `callerBound`. One that acts on who calls it (it refuses callers by name, or keeps its caller's name) says `callerBound: true` and is never held | `src/contracts.ts` (`placeOrder`), `tests/functions.test.ts` |
| What the function learned on the wide event, beside the account connect's kit records | `src/functions.ts` |
| Trace payloads off: `import "iii-effect/private"` first, so a person's data stays out of the engine's traces whatever the environment says, with every query value redacted on Effect's client span (a `Redacted` parameter too). In every worker, `layer()` keeps the SDK helpers' `fetch` patch off and sends no trace header with a request out | `src/index.ts` |
| A value in a request path (an id, an address) goes in `params`, with `{name}` where it goes, so connect's span and failures name the template and not the value; `pnpm check:worker` holds every worker with payloads off to it, this template and its copies from their first commit. Its paths hold no value; `workers/gmail/src/send-as.ts` has one that does. A literal part of a path stays in the template, never in a param beside a placeholder, and a worker whose paths are templates asserts each one's exact request, `sent.map(wentTo)`, in `tests/request-paths.test.ts`, as `workers/firecrawl/tests/request-paths.test.ts` does | `src/functions.ts`, `src/events.ts` |
| A dev start that runs only on this worktree's scratch engine (`pnpm engine`): `--import ../../scripts/engine-check.ts` checks `III_URL` on every start and watch restart | `package.json` (`scripts.dev`) |
| Tests on Vitest (`package.json`'s `test`) against `connect/testing` and `person-approval/testing`, the stand-ins connect and person-approval export on purpose as their `testing` entries, imported from `tests/` alone: what is sent, what comes back, what a person approved and what they said no to | `tests/functions.test.ts`, `tests/events.test.ts` |
| A change as an event: a private `<worker>::on-<thing>` with ids only, polled once per connected account with `changes()` and `keys` (every connected account) while observed, each cursor in `state`, an `event_id` from the account, item and change time, its interval and bound settings | `src/events.ts`, `src/contracts.ts` (`itemChanged`), `src/settings.ts`, Events above |
| A type check of the worker and its page by tsrs with Effect's diagnostics (`pnpm typecheck workers/<name>`), and by tsc beside it in CI | `package.json` (`typecheck: tsc --noEmit -p tsconfig.json && tsc --noEmit -p ui/tsconfig.json`), `tsconfig.json` (extends the base), `ui/tsconfig.json` (extends `iii-effect-ui/tsconfig.page.json`); neither sets plugins of its own |
| The last items at once when the person comes back to the page, said to be updating or how old they are (`LastUpdate`); which failures leave them standing (`unavailable`), every other one clearing them | `ui/src/page.tsx`, `ui/src/state.ts` |
| A page in iii's console reading a function through its contract, a connect failure shown with its sign-in link | `ui/page-body.tsx`, `ui/src/state.ts`, `ui/src/page.tsx`, `tests/page.test.ts` |
| A page that [loads when it is opened](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect-ui/README.md#a-page-that-loads-when-it-is-opened): the console runs `page.js` on every visit, so it only registers the page and draws its header; the page itself is a file of its own, with the catalogue of logos in it, so the header shows a plug until it is there | `ui/page.tsx` (`pageFromModule`), `ui/page-body.tsx`, `ui/build.mjs` (`pageModules`), `src/index.ts` (`modules`) |
| What is kept of an account goes when the person removes it: the poll names the cursor's `owner`, and `forgetsRemoved` gets the events' `kept` | `src/events.ts` (`forgetting`), `src/contracts.ts` (`onAccountRemoved`) |
| Permissions: reads allowed, writes left to approval, the reload hook and the event's poll denied, no rule for the event, which is private | `iii-permissions.yaml` |
| A skill in iii's layout, and a README that is a registry page | `skills/SKILL.md`, this file |
| A function that needs a model asks it through iii's model router with `effect/ai`, holding no vendor key: a service worker adds it as `workers/greeter` does (`src/compose.ts`), not through the service's own sign-in. The router's traces keep what is sent, whatever this worker's `III_DISABLE_TRACE_PAYLOADS`: a service worker that sends a person's content to a model says so in its README, and decides deliberately whether an agent may spend tokens without approval | `workers/greeter` |
| Lint that keeps tests honest (`@interfere/landmines`): the real handler under test, behind a stand-in for connect only | `oxlint.config.ts` at the root; `tests/functions.test.ts` |
| Ultracite on oxlint with its anti-slop and gdp presets: inputs parsed with Schema, no assertions; the copy starts with no findings and no counts | `oxlint.config.ts` and `lint-counts.json` at the root |
| Named for its service, also when it sits behind a layer: it then imports the layer's `./backend` and serves its contracts; a worker that is only a backend is `<layer>-<backend>` (`messages-bridges`) | `package.json` (`sample-service` sits behind no layer) |
