# dropout

Dropout behind the [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching) layer, where every function that reads or changes something in Dropout refuses; the layer's version, the membership change's describe line and the settings' reload answer. Dropout is a Vimeo OTT storefront, and the Vimeo OTT API serves the store's owner, not its viewers: there is no API for a viewer's account. So those functions refuse with `NotOffered`, naming the signed-in web sessions route; its public series, seasons and search name the same route, as a signed-out visitor. [`web-sessions`](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) runs such routes; this worker does not call it. Marking a video watched is the one that refuses otherwise, with `NotPossible`, because Dropout's own app has no control for it. The contracts are the ones these functions keep: My List, Continue Watching, the membership, what is new, progress and history behind the layer, and Dropout's series, seasons, search, viewer profiles and membership changes beside it.

## Install

```sh
iii call compose::add worker=watching
iii call compose::add worker=dropout
```

## Quickstart

Through the layer, as any caller does:

```sh
iii call watching::list-items::list service=dropout list=my-list
# refuses with NotOffered: "The dropout backend does not offer reading My List or Continue Watching: Dropout has no API for a viewer's account: the Vimeo OTT API it runs on serves the store's owner, not its viewers. It needs the signed-in web sessions route."
```

Or Dropout's own functions directly:

```sh
iii call dropout::videos::search query="dimension 20"
# refuses with NotOffered: searching Dropout, and why
```

## Configuration

Entry `default-dropout` in the default Compose namespace (`dropout` when started directly). Change it with `configuration::set`; the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `profiles` | `{}`: every account's main profile | Which viewer profile is the person's, per connected account name, by the name Dropout shows, such as `{"home": "Kids"}` |

Each profile keeps its own My List, Continue Watching and history. Each call that names an account records that account's profile on its wide event.

## Functions

Dropout's own:

| Function | Does |
| --- | --- |
| `dropout::series::list` | Refuses with `NotOffered`: Dropout's series |
| `dropout::series::get` | Refuses with `NotOffered`: a series and its seasons |
| `dropout::episodes::list` | Refuses with `NotOffered`: a season's episodes, in order |
| `dropout::videos::search` | Refuses with `NotOffered`: series and videos matching a query |
| `dropout::profiles::list` | Refuses with `NotOffered`: the account's viewer profiles |
| `dropout::membership::change` | Refuses with `NotOffered`: another plan, cancel or resume, with what it charges among its arguments. It spends money: a call the rules hold never runs, and every other call refuses before anything is asked of the person, spending no approval |

Behind `watching` (internal, called through the layer as `dropout::watching::…`): `version` answers the contract's version; `lists::list`, `list-items::list`, `list-items::add`, `list-items::remove`, `subscriptions::list` (the membership), `releases::list`, `progress::get`, `progress::set` and `history::list` refuse with `NotOffered`; `watched::set` refuses with `NotPossible`.

An item's id is an opaque string: pass back what a function gave.

## What a person can do in Dropout, and how it is reached here

| In Dropout's own app | Through an API | Needs another route | Not possible |
| --- | --- | --- | --- |
| See My List and Continue Watching |  | `watching::lists::list`, `watching::list-items::list` |  |
| Add to My List, take off it |  | `watching::list-items::add`, `watching::list-items::remove` |  |
| See the membership and its plan |  | `watching::subscriptions::list` |  |
| Change the plan, cancel or resume (moves money) |  | `dropout::membership::change` |  |
| See what is new |  | `watching::releases::list` |  |
| See or set where one stands |  | `watching::progress::get`, `watching::progress::set` |  |
| See what was watched, per profile |  | `watching::history::list` |  |
| Browse the series, a series' seasons, a season's episodes |  | `dropout::series::list`, `dropout::series::get`, `dropout::episodes::list` |  |
| Search |  | `dropout::videos::search` |  |
| See the account's viewer profiles |  | `dropout::profiles::list` |  |
| Mark a video watched or not |  |  | `watching::watched::set`: Dropout's app has no control for it (`NotPossible`); set progress to the end, or to 0 |

Through an API: 0. Needs another route: 10 rows, 15 functions, every one refusing with `NotOffered` and naming the signed-in web sessions route. Not possible: 1 row, 1 function.

## Permissions

Reading changes nothing, so an agent may call the read functions without approval. `dropout::membership::change` spends money (`onBehalf: "spends"`): it is left out, so an agent's call needs approval, and the deployment's approval-gate `always_ask` names it, so no mode or grant lifts that; `dropout::membership::change::describe` says in one line what, from which account and for how much. It is served behind the rules' guard, so a held call never runs, and every call that runs refuses with `NotOffered` before it would ask for the person's approval. The `dropout::watching::…` functions are internal: callers reach them through `watching`, whose own permissions hold. `dropout::on-config-change` re-reads the settings; agents may not call it.

## Observability

Each invocation is one wide event (`engine::logs::list` with the call's trace id) with a `dropout` field holding `refused` (the capability refused), and `account` and `profile` when the call names an account. Inputs and outputs stay out of traces (`III_DISABLE_TRACE_PAYLOADS`).
