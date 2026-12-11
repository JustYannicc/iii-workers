# nebula

Nebula behind the [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching) layer, where every function refuses today and names the route it needs. Nebula has no public API for a viewer's account, so each function refuses with `NotOffered`, naming the signed-in web sessions route, which this repository does not have. Nebula's catalogue needs no account but has no sanctioned API either, so it names the same route. The contracts are the ones these functions keep: Watch Later, the creators followed, what is new, progress and history behind the layer, and Nebula's creators' channels, podcasts and classes, following one, its catalogue with Nebula Originals, Plus and First, search, and the membership beside it.

## Install

```sh
iii call compose::add worker=watching
iii call compose::add worker=nebula
```

## Quickstart

Through the layer, as any caller does:

```sh
iii call watching::releases::list services='["nebula"]' since=2026-12-01T00:00:00Z
# { "items": [], "problems": [ { "service": "nebula", "code": "not_offered",
#   "message": "nebula: Reading what is new from the creators the person follows is not possible yet: Nebula has no public API for a viewer's account. Planned route: the signed-in web sessions route" } ] }
```

Or Nebula's own functions directly:

```sh
iii call nebula::videos::search query=trains
# refuses with NotOffered: Searching Nebula, and why
```

## Configuration

Entry `nebula` in iii's configuration worker. Change it with `configuration::set`; the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `include_podcasts` | `true` | Whether the lists (saved podcast episodes), the creators followed and what is new include Nebula's podcasts beside its videos |

Each call records the setting on its wide event.

## Functions

Nebula's own:

| Function | Does |
| --- | --- |
| `nebula::channels::get` | Refuses with `NotOffered`: a creator's channel, podcast or class |
| `nebula::channel-videos::list` | Refuses with `NotOffered`: its videos or episodes, newest first, or a class's lessons in course order |
| `nebula::following::set` | Refuses with `NotOffered`: follows or unfollows it (a write the rules see) |
| `nebula::videos::list` | Refuses with `NotOffered`: the catalogue, a category, or Originals, Plus, First |
| `nebula::videos::get` | Refuses with `NotOffered`: one video, by slug or id |
| `nebula::videos::search` | Refuses with `NotOffered`: videos, channels, podcasts and classes matching a query |
| `nebula::categories::list` | Refuses with `NotOffered`: Nebula's categories |
| `nebula::membership::get` | Refuses with `NotOffered`: the membership, active, plan, when it renews or ends |
| `nebula::membership::change` | Refuses with `NotOffered`: another plan, cancel or resume. It moves money, so it is served behind the rules' guard: a call they hold never runs, and every other call refuses |

Behind `watching` (internal, called through the layer as `nebula::watching::…`): `version` answers the contract's version; `lists::list` (Watch Later, continue watching, saved podcast episodes, with the ids `watch-later`, `continue-watching`, `saved-podcast-episodes`), `list-items::list`, `list-items::add`, `list-items::remove`, `subscriptions::list` (creators followed), `releases::list`, `progress::get`, `progress::set`, `watched::set` and `history::list` refuse with `NotOffered`.

An item's id is an opaque string: pass back what a function gave.

## What a person can do in Nebula, and how it is reached here

| In Nebula's own app | Through an API | Needs another route | Not possible |
| --- | --- | --- | --- |
| See Watch Later, continue watching, saved podcast episodes |  | `watching::lists::list`, `watching::list-items::list` |  |
| Add to Watch Later or save a podcast episode; take it off |  | `watching::list-items::add`, `watching::list-items::remove` |  |
| See the creators followed |  | `watching::subscriptions::list` |  |
| Follow or unfollow a creator |  | `nebula::following::set` |  |
| See what is new from them |  | `watching::releases::list` |  |
| See or set where one stands |  | `watching::progress::get`, `watching::progress::set` |  |
| Mark watched or not |  | `watching::watched::set` |  |
| See what was watched |  | `watching::history::list` |  |
| Open a creator's channel, podcast or class, and its videos |  | `nebula::channels::get`, `nebula::channel-videos::list` |  |
| Browse the catalogue, Originals, Plus and First; open a video |  | `nebula::videos::list`, `nebula::videos::get`, `nebula::categories::list` |  |
| Search |  | `nebula::videos::search` |  |
| See the membership |  | `nebula::membership::get` |  |
| Change the plan, cancel or resume (moves money) |  | `nebula::membership::change` |  |

Through an API: 0. Needs another route: 13 rows, 19 functions, every one refusing with `NotOffered` and naming the signed-in web sessions route. Not possible: 0.

## Permissions

Reading changes nothing, so an agent may call the read functions without approval. `nebula::following::set` acts in the person's name and needs approval. `nebula::membership::change` moves money: it is left out, so an agent's call needs approval, and it is served behind the rules' guard, so a held call never runs. The `nebula::watching::…` functions are internal: callers reach them through `watching`, whose permissions hold. `nebula::on-config-change` re-reads the settings; agents may not call it.

## Observability

Each invocation is one wide event (`engine::logs::list` with the call's trace id) with a `nebula` field holding `refused` (the capability refused), `include_podcasts`, and `account` when the call names an account. Inputs and outputs stay out of traces (`III_DISABLE_TRACE_PAYLOADS`).
