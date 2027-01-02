# events

Finds wide events by any field. Every function call on an engine whose workers use [`iii-effect`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect) leaves one wide event: what the call learned, its outcome, its trace id. The engine keeps the newest of them for an hour and lists them by trace, time and severity only, so there is no way to ask for "the event where the order number is 1042". This worker stores each wide event as the engine receives it and answers that: from something you know (an order number, an account, a link, a failure) to the events, and from each event to its trace.

## Install

```sh
iii call compose::add worker=events
```

## Quickstart

```sh
# Something happened to order 1042 yesterday.
iii call events::search where='[{"equals":"1042"}]' from=2026-12-03 to=2026-12-04
# { "events": [{ "id": "…", "time": "…", "trace": "…", "action": "…", "outcome": "…", "event": { … } }],
#   "searchedBackTo": "…", "tookMs": 2 }

# How many calls failed today, and of which function.
iii call events::count where='[{"field":"outcome","equals":"failure"}]' from=2026-12-04 by=iii.function
# { "events": 12, "groups": [{ "value": "…", "events": 9 }, …], "countedBackTo": "…", "tookMs": 1 }

# Every wide event of the call chain one of them belongs to, then the spans of that chain.
iii call events::search where='[{"field":"traceId","equals":"<trace>"}]'
iii call engine::traces::tree trace_id=<trace>
```

## Configuration

Entry `default-events` in the default Compose namespace (`events` when started directly). Change it with `configuration::set` (or by editing the engine's `config/default-events.yaml`); it applies without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `record` | `true` | Store wide events as they arrive. `false` stops storing; what is stored stays searchable until it ages out. |
| `retentionDays` | `30` | Events older than this are removed. |
| `maxMegabytes` | `2048` | How much disk, in MiB, the events and their index may take. At the limit the oldest events are removed to make room, so the store always holds the newest. |
| `neverStore` | `*password*`, `*passwd*`, `*secret*`, `*authorization*`, `*cookie*`, `*token`, `*api_key*`, `*apikey*`, `*private_key*` | Fields taken out of every event before it is stored, with everything under them. A dotted path; `*` stands for any run of characters; case is ignored. |
| `searchSeconds` | `2` | How long one search may look before it answers with what it found and a `next`. |
| `catchUp` | `true` | After a start, a reconnect, or when the engine reports it dropped records, read the engine's recent logs for wide events that did not arrive. |

```json
{
  "id": "events",
  "value": {
    "retentionDays": 14,
    "neverStore": ["*password*", "*token", "customer.email"]
  }
}
```

`neverStore` applies to events stored from then on; events already stored keep what they had until they age out. The store's place is not a setting but the environment variable `EVENTS_DATA_DIR` (default `data/events` under the working directory, which under Compose is the project directory): the file `events.sqlite` and its two write-ahead companions.

### Index only administrative changes

Set `EVENTS_MODE=admin-only` for a separate, restricted index. In this mode both the live recorder and catch-up accept only signed administrative changes. The general recording, trace, session and search telemetry descriptions below apply to the default mode. The same five reads work in either mode.

```sh
iii call events::search where='[{"field":"operation","equals":"key.revoke"}]'
```

Each event has `action: "administration"`, an operation, an outcome (`applied`, `failed` or `uncertain`), a random delivery UUID and the database time `at` in Unix milliseconds. The operations are `key.revoke`, `model.enable`, `model.disable`, `account.enroll`, `account.sign_in` and `account.retire`. Keep actors, targets, private audit details and credentials in the authoritative store. Never include them in a search or an engine call.

- Give each instance a private `EVENTS_DATA_DIR`. Never let two tasks use `admin-events.sqlite` or its WAL at the same time. The managed release stops the old task before reusing the file. This preserves acknowledged history within retention limits across restarts, compatible upgrades and automatic writer replacements. A host restored from PostgreSQL alone starts with an empty index because the file lives outside PostgreSQL.
- Set `EVENTS_ADMIN_KEY_FILE` on Events and its trusted publisher to the same local file containing 32 random bytes encoded as 64 lowercase hex digits, mode 0600 or 0400. Rotate it with the task. Setting `POOL_NAME` or the key path on Events requires explicit administrative mode. Invalid modes, missing directories in the environment and invalid keys fail startup.
- Keep the worker port, database, key file and every process that can read it trusted. The permissions manifest documents intended access. Enforce access at the network and agent gates. The engine sees the canonical body and an HMAC in a log attribute. A reader can replay that pair, but cannot change its signed time or contents. The index deduplicates retained copies. It never uses the engine's trace, caller, service or other log fields to build a hit. The worker disables invocation telemetry and prints fixed failure notices in this mode. This does not filter the engine's own logs or other workers' telemetry.
- Import `events/admin` in the trusted service. In a private PostgreSQL transaction use `initializeAdminAuditInTransaction` during startup, or use `initializeAdminAudit` outside a transaction. Provision `events_admin_outbox` in a trusted schema. Producers need only `INSERT(operation,outcome)` on this table. The publisher needs `SELECT`, `UPDATE` and `DELETE` and permission to check ownership. Use a private SQL connection with tracing disabled.
- After authorization, run `recordAdminAudit({ operation, outcome })` in the same fenced transaction as the restricted audit and committed decision. A rollback removes both. For an external action, persist intent privately first and record the resolved or uncertain outcome with the private reconciliation decision. Never retry the action to fix a missing search result. These helpers expose no engine function.
- Run `deliverAdminAudit(checkOwnership)` periodically outside any invocation or transaction. Supply a repeatable Effect that fails if the publisher has lost ownership. Each call claims up to one due row and returns the number acknowledged. A later exact match from `events::search` acknowledges delivery. Missing receipts back off for up to five minutes between attempts. Monitor `adminAuditStatus` for pending work and degradation (two attempts or a row older than one minute). Disabling recording, dropping a required field with `neverStore` or expiring a record before confirmation can leave a row pending indefinitely.

Search is a disposable view. A restart can catch up from recent engine logs signed with the same key. After replacement with a fresh key and index, the publisher can recover pending deliveries from PostgreSQL. Already acknowledged entries are gone from search. Keep the restricted audit independently for the history you need.

## Functions

For a search or count with `from`, `incompleteHistory` warns that the interval starts before the oldest stored event. `retainedFrom` gives that event's time, or null if the store is empty. Compare `searchedBackTo` or `countedBackTo` with `window.from` for actual coverage. If a session lookup stops early, pass `next` as `cursor` with the same id for older events, even after an empty page.

| Function | Input | Returns | Fails with |
| --- | --- | --- | --- |
| `events::search` | `{ where?, from?, to?, limit?, cursor?, select? }` | `{ events, next?, stopped?, searchedBackTo, incompleteHistory?, retainedFrom?, hints?, window?, tookMs }`, newest first | `InvalidSearch`, `StoreUnavailable` |
| `events::count` | `{ where?, from?, to?, by?, cursor? }` | `{ events, groups?, otherGroups?, next?, stopped?, countedBackTo, incompleteHistory?, retainedFrom?, hints?, window?, tookMs }` | `InvalidSearch`, `StoreUnavailable` |
| `events::fields` | `{ matching?, limit?, values? }` | The fields that exist, most used first, each with its most common values | `StoreUnavailable` |
| `events::session` | `{ id, limit?, cursor? }` | The session's own event and the invocation events that touched it, `continues` and `continuedBy` for a session that carried on under its key; `hints` when nothing belongs to the id | `InvalidSearch`, `StoreUnavailable` |
| `events::status` | `{}` | What is stored, the limits, and what the recorder stored, skipped and lost | `StoreUnavailable` |

`InvalidSearch` carries a `reason` that says what to change. `StoreUnavailable` means nothing was recorded yet or the store's file cannot be read.

### Searching

`where` is a list of conditions; an event must satisfy all of them. Each names a `field` as a dotted path (`order.id`, `iii.function`, `error.message`) or leaves it out to look at every field, which is how you search with a value and no idea where it is kept.

| Condition | Matches when | Notes |
| --- | --- | --- |
| `{ "equals": "1042" }` | a field holds exactly that value | Exact and case-sensitive. `1042` finds the number and the text. |
| `{ "contains": "timeout" }` | a field's text contains it | Ignores case. Looks at the first 256 characters of a value. |
| `{ "field": "durationMs", "atLeast": 5000, "atMost": 60000 }` | the field is a number in the range | Either bound alone works. Text is never in a range. |
| `{ "field": "error", "exists": true }` | the event has the field, or anything under it | `false` for events without it. |

`from` and `to` bound the time: an ISO 8601 time or date (UTC unless it names a zone), or a span back from now (`30m`, `24h`, `7d`, `2w`). The answer's `window` says how they were understood. A list is found by any of its items: `{"field":"session.traces","equals":"<trace>"}` finds the session that lists that trace. `select` returns only the named fields of each event.

Each event comes back as `{ id, time, trace, action, worker, outcome, sessions, event }`: the wide event itself under `event`, and what leads on from it beside it.

A search looks from the newest event backwards and stops when it has `limit` events (20 unless you say, 200 at most) or when its time budget ends (the `searchSeconds` setting). Either way the answer has `stopped` (`limit` or `time`) and `next`; call again with `"cursor": next` and the same conditions to continue with older events. A cursor belongs to its search: with other conditions or another window it is refused. `searchedBackTo` is how far back it looked. No `next` means all stored events in the window were checked. Check `incompleteHistory` before counting on the whole interval.

When a search finds nothing and the question may be why, the answer says so under `hints`: a field no event has, with the fields that look like it (`order_id` → `order.id`, `trace` → `traceId`); a group named where a value was meant (`order`); a value that differs only in case (`Failure`, stored as `failure`); a time window outside what is stored. No hint means the question was fine and nothing matched.

### Counting

`events::count` takes the same `where`, `from` and `to` and answers how many events match; with `by` it also lists the values of that field among them, most events first (50 at most, `otherGroups` says how many more). An event counts once for each value it holds of the field, so a list counts once per item. Everything stored, grouped by a field with few values, is read from counts the worker keeps and costs nothing; any other count reads the matching events and stops at the time budget like a search, with `next`: call again with it as `cursor` and add the answers up.

What a search costs depends on whether the index can lead it:

- **Led by the index, milliseconds whatever is stored:** `equals` on a field or on any field; `contains` and ranges on a field with few distinct values (an outcome, a function name, an error message); a range that few events are in.
- **Read event by event, newest first:** `contains` on a field with many distinct values or on any field, `exists`, and a range most events are in. These are fast when matches are recent and take the time budget, then a `next`, when the match is rare or absent. Narrow them with `from` and `to`, or add an `equals`.

### From an event to its trace, and to its session

Every event carries `trace`. `engine::traces::tree` with that trace id is the call chain; searching `traceId` for it gives the wide event of every function in the chain.

An event that belongs to a session carries `sessions: [{ name, id, key, own }]`. `events::session` with that `id` returns the session's own event (once the session ended) and the invocations that touched it, oldest first. So a session is reached from any of its invocations, and they from it.

A touch that arrives while a session is ending opens a new one under the same key, which `iii-effect` marks with `session.continues`. `events::session` follows that too: `continues` is the id of the session this one continues, `continuedBy` the id of the one that continues it (known once that one has ended and left its event). An invocation whose event names no session id (the session was not known to the worker yet) belongs to none here; it is still found by its key with `events::search`.

### What there is to search by

`events::fields` lists every field the stored events have, with how many values of it are stored, whether they are text or numbers, and its most common values. A field with more than 500 distinct values (an id, a link) is marked `manyValues` and shown with one recent value instead.

## What it stores, and who can read it

**Stored:** every wide event of every worker on the engine, whole, minus the `neverStore` fields. A wide event holds whatever its handler put on it: order contents, email addresses, links, error messages. The defaults remove fields that are named like credentials; they do not know what is personal in your events. Add those fields to `neverStore`, or keep them off the event in the handler.

**Not stored:** ordinary log lines, spans, function inputs and outputs (those are on the engine's spans, not on wide events), and the worker's own wide events. What someone searched for is therefore on the engine for as long as the engine keeps its log records (an hour by default, under `search.where` of the `events::search` event) and not in the store.

**Who can read it:** anyone who can call functions on the engine. The engine's worker port has no sign-in, so that is every process that can reach the port, exactly as for the engine's own logs and traces, but for 30 days instead of an hour and searchable. Keep the port where it is reachable only by what you trust, and treat the data directory like the events themselves. `iii-permissions.yaml` records that agents may call the five functions; tighten that in the approval gate for agents that should not see every event.

**Leaving:** events leave by age (`retentionDays`) and by size (`maxMegabytes`), oldest first. There is no function that deletes a chosen event; to remove everything, stop the worker and delete the data directory.

## How it works

The engine calls the event function `observability::on-log` for every log record it stores. The worker observes it with a filter, so the engine delivers only records marked `evlog.wide_event` (the mark `iii-effect` puts on each wide event), and stores those whose body is a JSON object.

- **It cannot slow the calls that produced the events.** The engine stores a record and hands it to observers on a separate task; nothing waits for an observer. The worker takes a record by putting it in memory and answering, and writes batches a few times a second.
- **It cannot feed itself.** The recorder runs in a thread of its own with a second connection to the engine, `events-recorder`, that has telemetry switched off: taking a record leaves no wide event and no span. (On the worker's own connection each record would leave a span holding the whole record in the engine's trace store.) The engine also keeps records produced inside an `on-log` activation from reaching `on-log` again. And the worker's own wide events, one per search with what was searched for on it, are not stored: a search never finds earlier searches.
- **The store** is one SQLite file through Node's built-in `node:sqlite`: each event's JSON, and one row per leaf of it, `(field, value, event)`, which is the index. An event's id is its time, so newest-first and time windows need no second index. The same field/value index is what ClickHouse-based log stores build for this; at a few million events on one server a file needs no second process. It is not iii's `database` worker (which Effect's `SqlClient` runs on here, through `iii-effect-adapters`): every insert and every search would be a call through the engine, and any caller of that worker could read and write the tables.
- **Searches do not hold the worker.** A search runs a few milliseconds at a time and lets other calls in between; interrupting the caller stops it.

### What is lost, and what is not

| When | What happens |
| --- | --- |
| The worker is slow or frozen | Other workers are unaffected. The engine queues about a thousand records for it, then drops the newest (`OVERFLOW`); `events::status` shows the engine's count under `engineDropped`. |
| The worker restarts | Records the engine stored meanwhile are read from its recent logs at the next start. The engine keeps 1000 log records for an hour (its `logs_max_count` and `logs_retention_seconds`), its own log lines among them: a quiet minute is recovered whole, a busy one only in its newest part. |
| The worker is killed | The same, and also what it had taken and not yet written: at most a fraction of a second. |
| The engine restarts | The engine's recent logs are in memory and go with it. Wide events it had received and not yet delivered are lost; so are events other workers could not send while it was down, beyond what their SDK holds for the reconnect. |
| The disk is full, or the store's file is damaged | Events are dropped and counted (`dropped`), the reason is printed to the worker's output, and the worker keeps answering. |
| More arrives than can be written | Up to 20,000 events wait in memory; beyond that the newest are dropped and counted. |

`events::status` has the counts: `received`, `stored`, `duplicates`, `skipped` (not a readable wide event, or the worker's own), `dropped`, `removed`, `caughtUp`, `engineDropped`.

The engine's observability settings bound all of this. With `logs_enabled: false` (or observability off) the engine stores no log records, `on-log` never fires and nothing is recorded. For the administrative audit trail, keep observability and logs enabled, use the in-memory exporter (`logs_exporter: memory`) and set `logs_sampling_ratio` to exactly `1.0`. The engine samples records workers send through `engine::log::info` before storing or forwarding them, so a lower ratio can cause Events to miss administrative records. Raising `logs_max_count` widens what a restart can catch up on.

### Measured

On a developer laptop (Apple silicon, NVMe); a small server will be slower where the disk is.

|  |  |
| --- | --- |
| Through a live engine on another machine | 150,000 wide events sent at 2,600 a second: all stored, none dropped |
| Search over 2.5 million events (3.9 GB) | `equals` on a field or on any field: under 2 ms. Three conditions on common values: 6 ms. `contains` on a field with few values, or one a recent event matches: under 1 ms. A search that has to read every event (`contains` on any field, no match): 2.1 s, never holding the worker for more than 5 ms at a time |
| Disk | 1.6 KB an event for events of 0.7 KB: the event and its index take about the same. The default 2048 MB holds about 1.3 million such events |
| Writing | 6,600 events a second into an empty store, 3,000 a second at 2.5 million; removing the oldest at 3,900 a second |

Beyond a few million events the single file is the limit: writes slow as the index outgrows memory, and every write touches index pages all over the file. One file per day is the next step if a store needs to be much larger.

## Permissions

The five functions only read, so agents may call them without approval where they may see every event. `events::on-log` takes log records from the engine's observer and `events::on-config-change` re-reads the settings; agents may not call either.

## Observability

Each call of the five functions is one wide event in the engine's logs (`search.where`, `search.found`, `search.stopped`, `search.tookMs` and the like; `engine::logs::list` with the call's trace id). The recorder leaves no events by design; what it does is in `events::status`, and its failures are lines in the worker's output starting with `[events]`.
