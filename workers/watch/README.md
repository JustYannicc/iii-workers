# watch

Estimate when a model provider will run short. Replay anonymous minute readings with reservations, overlapping limits and independent resets.

## Install

```sh
iii call compose::add worker=watch
```

Run Watch with `III_EFFECT_FAILURE_WIRE_MODE=redacted` in its environment. The SDK can record a thrown error on an execution span even with payload tracing off, and the redacted failure format keeps free text off those spans. iii-effect reads the variable once, when serving starts, so an operator rolls back by setting `legacy` and restarting Watch. The dashboard doesn't depend on it: it turns every unexpected error into `WatchUnavailable` with fixed text before the wide event or the span records it, in either mode.

## Quickstart

```sh
iii call watch::runway --json '{"provider":"example","now":3600000,"history":[]}'
```

With no readings there is no exhaustion estimate. Pass a chronological series of minute readings, each with a UTC millisecond timestamp (`at`) and an array of `routes`. Use opaque synthetic account and bucket labels. Give every route drawing on the same balance the same bucket label. A second key adds no capacity.

## Configuration

The simulation reads only its arguments. Monitoring is off unless `POOL_WATCH_CONFIG_FILE` names a private JSON file. The monitor needs the stock cron worker and a PostgreSQL database shared with the pool writer. In the managed layout the [database owner initializes Watch history](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/database.md) and Pools acquires the lease. At startup Watch waits up to two minutes for the readings and lease tables and this task’s lease. It never acquires the lease itself. If the lease is lost, restart the worker with the new task. Use a separate database or schema per pool.

On the first TERM or INT, Watch stops accepting new notification work and database connections. After five seconds it closes any remaining monitor pool sockets, including connections still opening. While serving, the socket silence limit remains 30 seconds. A second signal forces exit 130. The writer owns the lease and quota sampler throughout.

A lost database reply leaves the transaction outcome unknown. On restart Watch reads the committed policy, incident clocks and outbox. A missed check can leave an availability gap or delay a warning. A posted notice without a recorded receipt may be delivered again after its claim expires. Reconcile by event ID before any manual action.

Use an absolute, separate health path that cannot replace any input. For a fresh installation, start with an empty schema and a trusted search path. Reserve the provider name `pool` for aggregate alarms. Use the same independent 32 random bytes per pool for database setup, the sampler and the monitor. Keep the alias key and database credentials out of the ordinary Gateway. Set `POOL_WATCH_ALIAS_FILE` to its absolute path. Keep it outside the database and backups, owned by the process user, with mode 0600 and no links. Retain the same bytes across restarts and restores. A missing or different input blocks access. There is no automatic migration or key rotation.

Account and bucket labels become separate provider-scoped aliases before storage. Shared balances retain one alias across slots. The stored price template uses the account alias. Replay uses authenticated, encrypted tie positions to preserve the selector’s ordering. Model, provider and unit names remain visible and must contain no private identifiers. Protect the database, including stable aliases, as private data. Readers need SELECT on `watch_alias_scope` as well as the report tables.

Set `POOL_NAME` to the pool scope, `POOL_OWNER_FILE` to the private task identifier file, and `POOL_DATABASE_URL_FILE` to a private PostgreSQL URL file. Remote connections require `sslmode=verify-full`. Give the monitor a private writable directory for `POOL_WATCH_HEALTH`, the path of its alarm file. The identifier and database files and the JSON configuration must have no group or other permissions.

```json
{
  "delivery": null,
  "policy": {
    "annualLimit": null,
    "otherMonthlyUsd": 0,
    "prices": [],
    "weekStartsOn": 1,
    "zone": "UTC"
  }
}
```

Metered providers can require independent evidence before readings or capacity recover. The packaged managed launcher supplies neither the adjacent `.metered` file nor its publisher. Listing providers without that evidence holds them even if the quota sampler is running. List them under `meteredProviders` at the top level of the configuration, at most 64 distinct names other than `pool`. Without that key nothing changes. With it, every tick reopens `<configuration file>.metered` beside the configuration: a regular file owned by the process user, mode 0600, one link, at most 1 MiB, holding one `watch-inventory-v1` snapshot for this pool (`pool`, `issuedAt`, `expiresAt` at most 120 seconds later, `effectiveFrom`, `effectiveUntil` at least 48 hours past expiry, and `declarations` with aliased accounts and counters). A listed provider without a current declaration that matches the regular capture keeps its readings and capacity incidents open and the heartbeat unhealthy, and raises no new capacity alarm, even for exhaustion: until evidence returns, only the heartbeat reports it. Set `effectiveFrom` at or before the earliest regular capture of the past hour, or capacity stays held. Watch never falls back to an earlier read. With `meteredProviders` set, the configuration must be written exactly as `JSON.stringify` writes it, apart from whitespace (no `1200.50`, `1e3` or `\u` escapes), so a duplicate key cannot hide; otherwise the monitor refuses to start with "Incomplete monitor configuration".

**Adding a provider to the team dashboard.** Declare its windows independently of use and make them available while the account is idle. If the first request adds a window or changes which limits the proxy reports, even a small draw can distinguish a used account from an idle one through `level`. For example, two closes with a new balance can change `unknown` to `ok`. Keep such a provider out of the team view until its idle readings have the same shape. Check paired histories before enabling it or replacing its proxy. A replacement that starts reporting a conflicting schedule only on first use can reveal that use when the dashboard withholds the reset. A monitor declaration alone does not populate dashboard readings.

Only a publication counts. Setup creates `watch_inventory_publication`, one row per pool holding the revision, issue time and SHA-256 of the one snapshot the producer published last. A file counts only while that row names exactly its bytes, so a copied, restored or superseded file holds like a missing one, and a deployment that lists `meteredProviders` without running a publisher holds every listed provider. The producer, one serialized writer per pool, imports `bootstrapInventory(pool)` and `publishInventory(scope, configFile, { revision, bytes, fence })` from `watch/inventory`. Bootstrap adds the pool's row once and never resets it. Each publication needs an authenticated revision and issue time, both higher than the head's; an equal one repeats harmlessly, anything else is `refused`. Pass the producer's lease as `fence` so a deposed task cannot publish. The publisher commits the head before the file appears and renames the file only while the head still names it (otherwise `superseded` or `expired`), so a crash in between holds instead of crediting. Watch checks the head at the start of each tick and again, rereading the file, under a shared lock just before it records credit; a publication that lands between the two reads counts where it declares the same as the first read. One that lands just after the tick's first read of the file still holds that tick, so keep the producer off the second of Watch's `15 * * * * *` tick. A lookup waits at most two seconds for the publisher's lock, and a failed or timed-out lookup holds that tick and records `inventoryHead` with its reason on the minute tick’s wide event. A missing file skips that lookup, so the absence of this field cannot confirm a publication.

Weekdays start at zero for Sunday. Each price row has a `provider`, a `priceAsOf` timestamp in UTC milliseconds, `monthlyUsdPerAccount` and `fixedMonthlyUsd`. Prices older than 36 hours withhold costs and totals. For a subscription, the account counts, the dial and the reserve warning do not need a price. A shared metered project cannot be sized without one. A quota plan can name a verified `equivalentAccount` as the template for additional subscriptions. A shared metered project uses zero per-key cost and projects usage from USD micros, counting the shared project once. Annualized usage assumes 52 weeks. Proposed additions are cumulative and never trigger notifications.

Set `annualLimit` to a nonnegative USD amount for the pool. Watch compares the annualized run rate (`annualUsd`) for current enrollment with this limit before rounding. The rate covers twelve months of subscriptions, provider fees and other recurring commitments, plus 52 weeks of projected metered usage. It counts any extra subscriptions needed to meet the reserve. Only a rate strictly above the limit counts toward a budget warning.

If `annualLimit` is `null` or the rate is unknown, Watch emits no budget signal and pauses recovery of any open budget incident. The offline [calendar spend](#calendar-spend) estimate uses accrued costs and dated commitments. It affects neither the warning nor recovery.

Settings control the capacity reserve, failure threshold, and history retention. Defaults are 20%, 5% over a complete quarter hour and 36 days.

Watch checks weekly and peak demand against the healthy account count at the close of each week. A recorded zero means no healthy accounts. Without a count, that week cannot establish a per-account reserve miss. A shared quota counts once regardless of account count. Two consecutive reserve misses can raise a warning. Forward projections still replay demand against current inventory.

## Check a configuration offline

From the repository root with dependencies installed and Node 26.15.0, pipe one synthetic JSON document to the source command. It takes no arguments, reads only stdin for configuration and starts no worker.

```sh
printf '%s\n' '{"delivery":null,"policy":{"zone":"UTC","weekStartsOn":1,"annualLimit":null,"otherMonthlyUsd":0,"prices":[]}}' | node workers/watch/src/check-config.ts
```

Exit 0 means the monitor accepts the JSON shape and Node recognizes the time zone. Exit 1 means invalid input. Exit 2 means unexpected arguments or a read failure. Messages never include input values. With `delivery: null`, no message leaves Watch.

Use UTF-8 and unique keys. Without metered providers or delivery the command replaces malformed UTF-8 with replacement characters and takes the last duplicate key. With either option enabled use the exact JSON encoding described above. The legacy pool supervisor rejects malformed UTF-8 and duplicate keys. It also requires the exact packaged zone, including UTC by default. Match `policy.zone` to `LEDGER_ZONE` on Ledger and the pool writer.

The command does not check file permissions, the supervisor's calendar rules, account aliases, price freshness or service readiness. Extra fields can pass this check. Worker settings still supply the reserve and failure threshold.

## Check metered runway offline

From the source repository with dependencies installed and Node 26.15.0, run this anonymous example. It starts no worker and calls no service.

```sh
node workers/watch/tests/metered-example.ts | node workers/watch/src/check-runway.ts
```

```json
{
  "firstMissAfterMinutes": 4,
  "oneLimitResetAfterMinutes": 8,
  "fullMinuteAfterPauseMinutes": 18,
  "bindingLimits": 3,
  "requiredRefills": 3
}
```

All times count from the final observation. Three limits bind together at minute 4. The first one listed resets at minute 8. The others reset at minutes 14 and 18. Changing their order can change the single reset shown. A whole new minute fits at minute 18 if the feasible part of the first miss runs, further use pauses, nothing queues and each reset restores its full limit before work. Even a limit that did not bind may need a refill. These times cannot establish service recovery.

For another synthetic example, pipe a single UTF-8 JSON document of at most 2 MiB to the same command with no arguments. Use JSON.stringify spelling for strings and integers. Line breaks and indentation are fine. The three required fields are shown in [the example](tests/metered-example.ts).

- `schema` is `"watch-metered-v1"`.
- `expected` declares the complete limits independently of the readings. Supply `complete: true`, one provider and model, the aliases of one project and every shared spend and rate window with its bucket, unit, limit and schedule. Fixed schedules use a period and a known boundary in epoch milliseconds. Calendar schedules use a time zone. Copying the list from the readings can hide a missing limit. The command cannot verify the source of the declaration.
- `readings` uses the `watch::runway` input shape with the provider, `now` and 61 consecutive minute observations ending at `now`. Use anonymous labels, integer counts, UTC epoch milliseconds and matching observations for every alias. Each alias repeats the same shared balances and reservations.

The check compares balances and demand in integer sixtieths of a unit. Even a one-unit shortage counts before a reset. It withholds the estimate when a sample needs prorating at a cutoff, the peak rate for a unit cannot be expressed in sixtieths or a usage total or scaled rate exceeds the safe integer range.

Exit 0 prints only relative times and counts. Exit 1 withholds the entire estimate for invalid or unsupported input, incomplete evidence, no future miss within 48 hours or no established full minute. This includes a limit too small even when full. Exit 2 means unexpected arguments or an I/O failure. Errors omit the input. The source command is separate from the packaged worker.

## Private monitoring

For managed pools use [checked quota sampling](https://github.com/JustYannicc/iii-workers/blob/main/workers/gateway/TEAM.md#checked-quota-sampling). Give its dedicated PostgreSQL client the policy audit lock privilege described there. The helper owns both the generation-checked capture and failed-read recording. It takes one committed reservation snapshot while policy edits are excluded. A request can change private reservations without preventing collection. A policy change or a policy lock timeout can still produce an unavailable reading. Start early enough for the actual capture timestamp to fall within the closing minute.

For a custom integration, run `initialize` from `watch/collector` before starting the monitor. Call `capture(routes, snapshot, capabilities, "regular", validAt, capabilitiesAt)` inside a transaction checked against the writer’s generation on a fixed one-minute schedule. Take `capabilitiesAt` before the inventory and capability reads. The sampler’s `validAt` rejects evidence two minutes old or older at capture time. Disconnected and unreadable slots retain `capabilitiesAt`. Connected routes retain their own observation times. Include outstanding reservations and settled project debits. Omit disabled or restricted models and inactive slots from the available inventory. Mark additional observations at resets with `"extra"`. They remain available to quota replay but cannot advance the monitor. The original three-argument call still works for untagged histories.

Stop writers and disable delivery before upgrading or restoring. Each pool schema tracks one destination. Restore `watch_outbox`, `watch_migrations` and `watch_delivery_gate` with history, alias scope, incidents, signal state and `watch_inventory_publication` from one snapshot. After a restore the head names an older publication, so providers hold until the producer publishes past it. Never restore the head alone, reset its revision or restore the snapshot file with it: an older head together with its own file counts again until the next publication. Preserve the migration marker and `blocked_until` even when the queue is empty. Never reset a missing deadline to zero. Losing both gate tables looks like a first upgrade. Verify the snapshot and any outstanding delay independently because item retries cannot establish a shared deadline. Lock waits consume the caller’s lease time. A sender must recheck authority and remaining time before acting. Lost acknowledgments can cause repeats.

If the route or capability read fails or the caller knows the inventory is incomplete, call `captureUnavailable(token, "regular")` for that tick. It checks the writer generation in its own transaction and records the time and a failure marker without routes, balances or error text. Never use it to retry an uncertain write. A different observation at the same timestamp is rejected. The caller must verify the expected inventory. Watch cannot infer a missing account from routes and capabilities that both omit it.

For an eligible route, a missing, duplicate or unreadable capability leaves the quota unavailable. A disconnect requires an explicit disconnect or a confirmed renewal hold. Neither case stores an old balance. Missing evidence interrupts the burn estimate. For Claude, capacity projections go on [without that account](#an-account-that-was-not-read). An unavailable quota reading tells you nothing about service readiness.

Keep the full `readStatus()` and `readProject({ teamSizes })` reads from `watch/queries` behind administrator authentication. They use a private database connection. The gateway can request a separate [team dashboard view](#team-dashboard) over iii.

The monitor writes `checkedAt`, `healthy` and `deliveryFailed` to the alarm file. When the live writer explicitly disables sampling, Watch adds `sampling: "not_configured"` and `mode` (`off` or `snapshot_only`). In this case `healthy` reports monitor operation alone. Watch skips quota planning and quota alarms, leaves open quota incidents unchanged and creates no quota reading. Usage sealing is checked independently. Weekly digests, delivery checks, history expiry and readiness collection continue. Watch reads the mode and lease together with its own database login. A missing, unreadable, expired or conflicting record, a different owner or generation, or a regular capture since the mode was written leaves the usual checks in force. Use an independent reader. Alarm after 120 seconds without a fresh Watch reading. Count from the last valid `checkedAt`, or from the start of monitoring if there has been no reading. A missing file never resets that clock. Alarm immediately on malformed or future readings, `healthy: false` or `deliveryFailed: true`.

Watch opens an incident when a provider’s readings are two minutes old, even if the sampler has stopped. An expired inventory also raises the pool heartbeat alarm. Rechecking the same capture cannot advance warning or recovery counts. Watch opens a warning the first time it observes a provider’s failure rate above the configured threshold for the last completed 15-minute interval. Other warnings require two observations. Critical incidents open immediately. Unresolved incidents record reminders after six hours and recovery requires three healthy readings. For capacity it takes [more than that](#capacity-notices). With `delivery: null`, the monitor records pending incident events and sends no notifications.

A subscription’s limit can end between the provider’s last answer and the capture. That capture has no balance of the account, but its readings are not stale. For at most two captures in a row, and only while that answer is under two minutes old, the other accounts decide about the provider. The forecast shows no figure (`learning`) unless a balance under two minutes old can stand in. It calls the pool exhausted only if this account could not serve either, because its streams are full or another of its limits is empty. No open readings or capacity incident recovers on such a capture. If an account really stops answering around the end of its own limit, the incident therefore opens up to two minutes later than at any other time.

A fresh zero subscription limit with no usable alternative is **exhausted** even with no recorded demand. Runway checks that a peer or Claude family alternative has capacity left after reservations. Reservations alone do not establish a zero balance. Watch can open a critical capacity incident on the first check. The team Health panel ignores reservations and confirms levels at two consecutive quarter ends. It can show Limited while the alternative is fully reserved, or count a connected account as healthy even when its balance is exhausted. Missing or stale readings do not establish a zero balance.

For a pool-wide check even with sampling off, read `teamAvailability` in the [private writer report](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/supervisor.md#monitor-the-task-and-stop-it). **No usable team account observed** calls for checking sign-in, holds or limits. **Unknown** means the evidence is insufficient. **Team account observed** describes the last inventory and minimum reservation, without authorizing a caller.

### Operations channel

A pool warning **No usage quarters sealed since …** gives the UTC start of the gap. Usage reports are incomplete for requests in that period. Check the [private writer snapshot and usage health file](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/supervisor.md#4-observe-and-stop). A fresh file alone cannot prove that sealing is advancing. Never replay expired deliveries. This warning goes only to the configured administrator destination and private incident records. It does not change team Health or trigger a restart.

The managed writer seals idle quarters too. Watch starts at the first whole quarter after this generation published its sampling mode, or the end of the latest seal if later. After six whole missing quarters, the first close is 75 minutes overdue. This allows [Ledger’s 65 minutes for long requests and settlement](https://github.com/JustYannicc/iii-workers/blob/main/workers/ledger/README.md#dashboard-usage). Two warning observations open one incident. Three distinct minute checks with a seal from this generation inside the allowed lag clear it. Recovery does not promise that earlier gaps were filled.

Watch uses PostgreSQL time, the managed 30-second lease renewed every five seconds and an indexed lookup of the latest sealed quarter. It reads no admissions. Watch pauses the check if it cannot confirm the generation or mode, the lease has 25 seconds or less remaining, or the seal read fails. When sampling is expected, a missing or stale capture, an unconfirmed writer or a failed read of failure counts also pauses the check. Missing metered quota declarations alone do not. Confirm mode publication after replacement. Older installations without the mode view cannot raise this warning. On rollback, a sender that cannot decode `usage_seals` retries that notice and eventually marks it dead. Check `deliveryFailed` and reconcile the pending incident before resuming delivery. Other incidents can still be sent.

To opt in, replace the null value of `delivery` in the private monitor file with an object like this one. The example is synthetic.

```json
{
  "functionId": "slack::chat::post-message",
  "channel": "C01234567",
  "providers": ["example"],
  "owner": "Operations",
  "signInUrl": "https://example.org/sign-in",
  "runbookUrl": "https://example.org/runbook"
}
```

Use a private administrators-only channel and list every monitored provider, up to 24. Use nonpersonal provider names and a duty role. The links are static HTTPS pages without credentials, query or fragment. Use no sign-in state, callback or token. Only the stock post function is supported. Configure the Slack worker separately with a bot token by secret reference, no user token, the intended default workspace and outbound access only. Restrict the console, worker ports, traces, logs and channel to trusted administrators. Deny agents access to messaging and administration. Disable payload tracing on the engine and workers. Check these boundaries with synthetic data before enabling delivery.

Optionally set `POOL_WATCH_ROSTER_FILE` to an absolute path to a separate private JSON array of configured account slots, for example `["slot-a","slot-b"]`. Use a regular file owned by the process user with mode 0600 and no links. Use only nonpersonal slot names accepted by `pools sign-in <account>`. Never put a provider address or an alias in the list. Watch compares the configured slots to the stored incident key locally. A missing match leaves the slot unnamed. The sign-in link opens the operator’s instructions, never a live authorization request.

- A confirmed disconnect names the matching slot. Without one, as in the packaged pool, it points to `accountsOut` in the [private writer report](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/supervisor.md#monitor-the-task-and-stop-it). So do stale readings, as the first place to look: a sign-in that the provider refuses between two renewals shows up as readings that fail. For Claude they point to `usagePages` in the same report too: an account that is only there, with `answered: false`, waits for Claude's usage page, and a new sign-in does not help. An account that an administrator signed out raises no notice and is only in `accountsOut`. Stale readings and missing inventory have their own alerts. Missing inventory does not establish a gateway outage.
- If the managed writer confirms an interrupted renewal with an uncertain outcome, [disconnect the account](https://github.com/JustYannicc/iii-workers/blob/main/workers/gateway/TEAM.md#reconciling-a-held-slot) first, then sign in again. The account still counts as paid. Its last balance and any earlier healthy reading cannot supply capacity. Watch queues one disconnect notice per occurrence and stays quiet through the sign-out that starts the repair. Three fresh samples showing the account connected again close the incident with one notice. Without a new sign-in, or once the account is no longer in the inventory, it closes silently after a day.
- An account that is read and left out, because use beyond its plan would be paid (Claude extra usage, Codex credits), gets one warning with the reason, what to do and its slot, or where to find it if Watch has no list of the slots. There is no reminder, and none after a restart. A second message follows when three checks have seen it connected again, even if its plan is used up. An administrator who signs it out ends it silently, and so does a day outside the inventory. If the account comes back while an earlier release runs after a rollback, that second message never comes. Meanwhile Watch stays healthy and judges the provider by its other accounts. This rests on a fresh answer in every capture: when the account's own reading fails, the provider's readings count as stale, as for any other account.
- When no account of a provider serves and at least one is left out like that, one critical notice says that nobody can use the provider. The readings are in order, so Watch's own `healthy` stays true unless something else is wrong. It ends with one notice when an account with something left serves again. The first message of either kind also comes later if delivery was not set up when it was due. An all-clear does not.
- While a renewal is still under way, for example waiting for the secret store, its account opens no incident, for at most 100 minutes. That holds only while another account of the provider can serve and none is unreadable without this reason. A warning that the provider's capacity is low waits until the renewal is over.
- Disconnect notices require sampling and a configured destination. With sampling off, Watch still checks usage seals and queues weekly digests for a configured destination. Watch can see a hold only while it is present at a check. An account with no enabled route is not reported until a route is enabled. A lost delivery receipt can produce a second copy of the same notice.
- After that first notice, the hold stays visible as `uncertain` in administrator sign-in status and as a provider disconnect in Health. Only the private weekly digest reminds administrators about interrupted renewals. There is no separate reminder post.
- [Low and critical notices](#capacity-notices) describe current or forecast capacity pressure. A full stream limit can trigger critical pressure. This says nothing about every account cooling down. Only a ready current plan can supply a suggested addition. Only the dashboard’s verified calendar case can supply a scheduled reset. Neither indicates when service will resume.
- At the first check from Monday 09:00 until the next local Monday in `policy.zone`, Watch queues one digest for the preceding Monday through Sunday. For each configured provider it reports whether scheduled checks observed a disconnect. Missing or unavailable evidence leaves coverage unknown. Complete means a current connection reading in every minute. An account that is out on purpose counts as read. It cannot prove uninterrupted availability. The digest includes no usage, team or model data. Failure-rate, reserve-plan and budget incidents remain private.

#### Capacity notices

Use the accounts of a pool only through the pool. If an owner uses one beside it, up to 35 minutes of that use can show in one step, and a small pool then gets a `WARNING` that is gone within the hour.

These are for people who can slow down or switch, not for buying accounts in time. The [forecast](#capacity-forecast) and its reserve warning do that, and the reserve warning stays private.

| Notice | When it comes | What ends it |
| --- | --- | --- |
| `WARNING`, capacity low | Two checks in a row find that the subscriptions run out within four hours at the rate of the last hour, or within one hour at the rate of the last 15 minutes. A metered project: within 48 hours at the higher of the two | `RECOVERED`, or `CRITICAL` in the same thread |
| `CRITICAL`, exhausted or near exhaustion | One check finds no account that can take a request, or that all run out within a minute. All streams in use count too | `RECOVERED` |
| Reminder, `updated` | Six hours after the last notice, while a check still finds capacity low or exhausted. It says which of the two holds then. Until then nothing is said if a critical pool can serve again but stays low |  |
| `RECOVERED` | Three checks in a row find that the work would last half as long again (six hours, or an hour and a half), and one account that can serve has a tenth left of every limit that holds back one of its models. A metered project needs only the three checks |  |

- A rate counts for four times as long as it was measured, so a rush of ten minutes warns only if little is left.
- Each limit has its own rate. A percentage of five hours says nothing about a percentage of a week.
- The models of one subscription take from the same limits, so their work counts as one. Capacity is low only when none of the models has a place left. An empty Fable week alone gives no notice.
- Accounts that are signed out, or left out because their use would be paid, do not count. The others are measured without them.
- An account that was added or signed in during the last hour counts at once with what it has. What it uses counts once it has been there for an hour.
- While no account has a tenth left, an incident stays open whatever opened it, also when nobody is working. Without current pressure there is no reminder.
- Without a full hour of readings there is neither a warning nor a recovery. That is so after a start, after a minute without any reading, and after an account was not read for ten minutes or more. A shorter gap of one account can delay both by up to ten minutes an hour later. A critical notice for a pool that nobody can use does not wait for that.

**Still needs action** describes the account at delivery, not during the week in the heading. Watch checks again on every attempt. Only the current week's digest can list a slot. Watch waits six hours after both detection and confirmation of its latest renewal notice. It requires an open disconnect and a fresh regular check that still shows the same hold or a confirmed disconnect. Missing or conflicting evidence, reconnection and deliberate administrator withdrawal give no reminder. An empty section is omitted. A missing section does not prove that every account works.

The digest lists up to eight slots, oldest open disconnect first, with elapsed days and the number left over. If one of them has no name, it points to `accountsOut` as well. Check administrator status for the rest. For an interrupted renewal, disconnect the account first, then sign in again. If the hold has already cleared but the slot is still disconnected, only sign in again. A later attempt can show different guidance under the same event ID. Keep delivery disabled after a restore until you compare receipts with the destination.

Watch sends `channel`, `text` and an optional `thread_ts`. The stock Slack worker (0.2.9) can forward extra fields added by the engine, including a calling worker UUID. This identifies the worker and is outside the message text. Watch sends no caller identity. The event ID in the text is stable across retries. An incident ID links openings, changes and recoveries. Watch accepts only a successful reply with the configured channel and a message timestamp. This confirms a post, not that anyone saw it. A timeout or a lost reply can cause a duplicate.

Only new monitor revisions and weekly summaries enter delivery. Earlier pending events stay private. The first receipt establishes the thread. A change from warning to critical can post immediately. After a change back, the next reminder says it. Ordinary reminders wait six hours after confirmation. Three distinct healthy readings close an incident, and a [capacity incident](#capacity-notices) only once enough is left. The sender leases one row at a time and retries failures after 30 seconds, doubling up to six hours. Stock Slack supplies no retry header to Watch. After twelve attempts the row is dead and blocks later revisions of that incident. Other incidents can proceed. Stop delivery and compare the event IDs and thread timestamps with the destination before repairing a queue. Preserve the destination binding in `watch_migrations` and the original workspace across replacements. Never redirect a live queue or replay an uncertain post blindly. For a planned replacement, stop Watch and drain outstanding calls before releasing the generation. Watch checks both leases in one final database statement before the call and fences settlement. A release after that check cannot withdraw an in-flight message. An abrupt stop can leave its receipt unknown.

With delivery enabled, an independent loop refreshes `POOL_WATCH_HEALTH` about every five seconds while preserving the monitor sample’s original `checkedAt`. `healthy` covers capacity and the monitor’s ability to evaluate alarms. `deliveryFailed` reports a failed or dead notice, an expired claim, an outstanding notice at least 30 seconds old, a stalled sender or a failed queue read. An empty queue does not test channel availability. Without delivery, a false flag does not confirm a post. Provide an independent observer and on-call subscription outside this task and channel. Alarm after 120 seconds without a fresh Watch reading. Count from the last valid `checkedAt`, or from the start of monitoring if there has been no reading. A missing file never resets that clock. Alarm immediately on malformed or future readings, `healthy: false` or `deliveryFailed: true`. Monitor the observer itself.

Grant simulations compare holding and redeeming a banked offer. The tests use synthetic inventory and an injected redemption boundary. No live grant adapter or redemption function is registered, so no attempt passes `prepared`.

Pools uses `watch/grants` to coordinate grants with routing, the way its vault coordinates a credential swap. A redemption first commits a `draining` attempt, which keeps new requests off its account on every provider, then waits until routing's `liveHolds` counts none on the account (`prepared`) or the bound runs out (`abandoned`, 90 seconds by default, two minutes at most). Each write is one READ COMMITTED transaction checked against the router's lease, taking the lease row, then route state, then the attempt table. `watchExclusions` is the router's exclusion source: `{ provider: "*", account }` for every account with an attempt in `draining`, `prepared`, `started`, `pending_reconciliation`, `uncertain` or `quarantined`, refusing when the table is missing or another generation owns the pool. After a takeover, `recoverGrantAttempts` abandons `draining` and `prepared`, turns `started` into `uncertain` (never retried), and hands `pending_reconciliation` back for reconciliation. `uncertain` and `quarantined` wait for an operator. For a managed release, use the restricted `watch_grant_attempts` query in the team guide’s Grants section. The package exposes no phase log. `grantPhases` is a library helper that returns the slot and phase of open attempts. Run `migrateGrantStore` before routing starts with the feed. Each router generation records that it read the feed, and a drain refuses until its own generation has, since only then does a `draining` row keep requests off. One grant runs per account at a time, on any provider. An expired drain whose waiter stopped is abandoned by the next grant execution on the account, and by `sweepGrantDrains`, which a runtime calls now and then. Every redemption starts with a write fenced by the lease, so under a lost lease it refuses with `lease` before answering anything.

## Operational gateway readiness

Set `POOL_AVAILABILITY_FILE` to the absolute path of the supervisor’s probe file, separate from Watch’s heartbeat, other health files and all configuration and key files. The legacy supervisor in `examples/pool-runtime` checks the gateway’s `/readyz` endpoint even when no requests arrive. Only HTTP 200 counts as ready. These samples measure gateway readiness at probe completion. They cannot establish continuous uptime or provider availability.

The supervisor atomically replaces a regular 0600 file owned by the Watch user. The file contains the task `owner`, `checkedAt` in UTC epoch milliseconds and an ascending `minutes` array. Each entry has the UTC minute start `at` and a boolean `failed`. Include the current minute and any observations from the preceding two minutes. A failure takes precedence over successes within a minute.

Watch checks the owner and writer lease, then uses PostgreSQL time for sample age, retention and the operational summary’s `asOf`. Missing, invalid, future or more than 90-second-old files provide no new observations. An absent file does not stop quota monitoring. History follows `retentionDays`. Only a later sample from the same generation that includes the earlier minute can close it. A replacement can add a failure and establish freshness without closing an unfinished minute from a prior generation.

The internal readiness helper groups the observations into the last 24 completed UTC hours, oldest first. Each hour includes `from` and excludes `to`. Counts distinguish observed, closed and failed minutes. Fewer than 60 distinct closed minutes leaves the hour `unknown`, with observed failures still counted. Complete hours are `ready`, `mixed` or `not_ready` for zero, some or 60 failed minutes. Late failures can change a completed hour. A stalled feed loses freshness independently of historical coverage.

`readStatus()` and `watch::status` omit the optional `readiness` field even if their database role can read `watch_availability`. Treat an absent field as unknown. Admission can depend on restricted balances. Counts and freshness can reveal changes to those balances or a task replacement even when a view hides the generation. Keep this history with operations. The status reader needs no access to the table or a view of it.

## Functions

| Function | Result |
| --- | --- |
| `watch::runway` | Provider health, paid and healthy counts, first unmet minute, next reset, deficit and unit |
| `watch::status` | Provider availability and open incidents for the gateway's [team dashboard](#team-dashboard) |
| `watch::planning-status` | Current planning advice for the administrator’s Models page |
| `watch::live-limits` | Pooled subscription balances and the next reset for each limit on the administrator dashboard |
| `watch::claude-weeks` | Grouped weekly limits and resets for the administrator's Models page |
| `watch::gauges` | [Projected spare capacity](#projected-spare-capacity) for each provider at current enrolment |
| `watch::forecast` | The planner's capacity forecast for the gateway's dashboard: per provider, the accounts current enrolment needs and what each asked addition of people would need ([capacity forecast](#capacity-forecast)) |

The `watch::runway` simulation measures consumption over the last 15 and 60 minutes. For subscriptions it carries the 15-minute rate on for one hour and the hourly rate for four, so a rate counts for four times as long as it was measured. For a metered project it carries the higher of the two on for 48 hours. Where bookings of that provider came back in the hour, the last five minutes only confirm the ones before them, and both rates end five minutes ago. A drop in those five minutes counts once a second reading shows it, as far as it exceeds the most that came back on any of the provider’s limits. Each window has its own limit, remaining balance, reserved units, refill period and reset time. A refill replenishes only its bucket. Report spend and rate windows separately for metered routes. A missing reading or ambiguous reset can leave the forecast unknown. Simulation results never trigger delivery or change a subscription.

For Claude simulations, supply the canonical model name and each counter’s optional `claudeWindow` name. For example, if `five_hour` and `seven_day` have capacity but `seven_day_opus` is empty, Sonnet can still have capacity. Without the counter names, Watch cannot tell which limits apply only to Opus.

## Permissions

Agents can run a simulation. It has no access to stored readings. Only a scheduled tick can run the optional monitor. The agent rules deny `watch::status`, `watch::planning-status`, `watch::live-limits`, `watch::claude-weeks`, `watch::gauges` and `watch::forecast`.

## Team dashboard

On Gateway’s Models page, Health reads `watch::status` through `gateway::team::health`. Pool status reads Pools, the gauges and capacity forecast read Watch, and both model usage and weekly tool usage read Ledger. These panels need a Gateway configured for a team. The current Gateway starts in personal mode only and hides them. Health, gauges and the forecast also need Watch monitoring and stored readings for their figures. Enable [minute sampling in Pools](https://github.com/JustYannicc/iii-workers/tree/main/workers/pools#quota-history-and-health) to supply regular readings.

The internal, read-only `watch::status` accepts `{}` only from the `gateway` worker. Watch always registers the function and checks the caller first. Other callers receive `StatusRefused`. Without `POOL_WATCH_CONFIG_FILE`, the gateway receives `WatchUnavailable` with the fixed message `Provider status unavailable`. With monitoring configured, Watch reads the private database after setup. Failed reads and unexpected errors return the same `WatchUnavailable`. Both that failure and the caller refusal retain their type under redaction even when the gateway cannot fetch failure details.

The only Health field Watch adds to the wide event is `page`, with the value `ok`, `refused` or `unavailable`.

The monitor uses scheduled metered inventory declarations. Health uses stored readings for counts and levels and a built-in schedule for resets. It reads open incidents separately and never opens the declaration file.

The privacy boundary is the pure view builder. It applies the same rules regardless of caller. The handler first checks for the worker name `gateway` and returns `StatusRefused` otherwise. This and the agent deny are extra layers. The engine cannot vouch for the identity behind a worker name.

| Output | Publication | Inputs and rule |
| --- | --- | --- |
| Top-level `asOf` | Always | Latest successful scheduled capture less than two minutes old, rounded down to a multiple of 900,000 UTC milliseconds. Null with an empty provider list if none is fresh. |
| `providers[].provider`, `paid`, `healthy` | Always | Provider name and distinct account counts from the same successful capture as `asOf`. A failed capture leaves that inventory visible only while it is fresh. `paid` counts all accounts present. `healthy` counts an account once if at least one route is connected and neither the capture nor the route is marked unavailable by the capability checks. An account whose limit ended after its last answer still counts. Quota exhaustion, router health, 429 retry holds and stream saturation do not affect this count. |
| `adminDisconnected`, `paidUsage` | Only when true | An account of the provider was disconnected by an administrator, or is left out because use beyond its plan would be paid. Never which, or how many. |
| `level` | Always | Confirmed availability from recent forecasts, using the thresholds below |
| `nextResetAt` | Always | Earliest declared day or month boundary after the time of the query, rounded down to a UTC quarter hour. Requires a connected account in the current capture and agreement with every reported schedule. Otherwise null. |
| Incident `provider`, `kind`, `severity` | Always for independent checks only | `readings` for stale readings, `disconnected` for a fresh group of routes with no connection, `heartbeat` for missing or empty inventory or a capture at least two minutes old |
| Incident `openedAt` and `updatedAt` | Always null | Sort by provider, kind and severity to discard opening order. |
| `deficit`, `exhaustionAt`, `unit`, `exactAt` | Always null | Reserved fields. Version 1 publishes no exact usage figures. |

Even a fixed calendar date can reveal first use if it appears only after a request. The only schedule on Health is the [Gemini API](https://github.com/JustYannicc/iii-workers/blob/main/examples/cliproxy/GEMINI.md) metered route for `gemini-3.6-flash`. Its proxy builds account and project limits locally, including when idle. Watch computes midnight in `America/Los_Angeles` for daily requests and midnight UTC on the first of the month for spending. The earlier boundary advances even when a balance is absent or still describes the preceding cycle. Watch checks each reported window against its schedule at observation time, including both UTC minute limits. A conflicting cadence, unit, kind, zone, duration or boundary withholds the whole provider’s reset.

Other providers have no declared reset on Health. No `fixed` window contributes a reset time, including Claude’s five-hour and weekly windows and Codex’s primary and secondary windows. These limits can still affect the level when the schedule is known. When a five-hour account is exhausted, the panel cannot tell the operator when it will come back. The level returning to `ok` is the only recovery signal.

Ledger’s true day total minus a frozen reading can reveal one person’s use. Version 1 never reads Ledger for this view. Any future publication of exact figures would have to wait until after the day closed and the entire day was certified. That capability is absent.

Watch omits the original forecast state, remaining balances, readiness, account and bucket labels, stream counts, holds and active request counts. Providers are sorted by name. Keep provider names free of private identifiers. Watch also omits all other incidents. In particular, forecasts can open `capacity` at either severity, member requests can open `failures`, and spend or demand can open `budget` and `reserve`. No independent check establishes `quota`. Watch's own monitor and alerts detect telemetry gaps. This answer cannot establish coverage.

### Administrator view of planning time

Only Gateway can read `watch::planning-status {}`. Watch checks the caller before checking the live generation. It returns the [planning advice](#planning-warnings-on-this-machine) from this monitor, independently of Health, gauges and forecast. The read never requests the planning slot. It carries a sizing or timing state, a history warning flag and an expiry. Only a measured warning carries the triggering duration in whole seconds. The page and the private health file use the same wording.

A completed plan can update the advice before the next file write. It cannot extend the sample’s two-minute lifetime. A missing, stale or future sample, an offline Watch or an unconfirmed generation makes the read unavailable. Explicitly disabled sampling clears the advice. After a restart Watch needs a new sample.

An administrator reading `watch/queries` inside the monitor can supply the local planning status reader to `readStatus`. A database-only read omits planning advice because it cannot establish how long this process took. The public Health view never includes this field.

### Administrator view of subscription balances

Only Gateway can read `watch::live-limits {}`. Watch reads verified enrollment, the reserve policy and scheduled captures in one read-only snapshot. It makes no provider request and takes no planning slot. Health is unchanged.

The report averages the remaining shares of measured subscriptions equally, after settled charges. A shared counter counts once across keys and models, but keys that cannot be read count separately because nothing links them. A zero counts. Accounts withdrawn by an administrator are excluded. Missing readings reduce coverage. A subscription without a limit, such as a plan with no five-hour limit, is left out of that row and counted separately, so the row never looks unread. Watch reports five-hour and weekly limits for Claude and Codex, plus the Opus, Sonnet and Fable weeks when recorded.

**Small teams.** With fewer than three people enrolled, Watch publishes a ten-point band for each limit from the scheduled capture in the minute ending at the last UTC quarter hour. Each band includes its upper edge. The first includes zero. For example, 40–50% covers more than 40% through 50%. The response contains only the upper edge, so the page can colour the band from its lower edge without revealing which side of the reserve the balance is on. No reset or refill information accompanies a band. A first-use window can reveal when someone started work, even through the time its row disappears. The snapshot stays fixed until the next quarter hour, and a reset between its capture and the boundary changes nothing. If a limit resets after its last reading but before the capture, that subscription counts as unread. Bands an administrator collects over time can show that a limit was refilled, to the quarter hour. This rule covers live percentages and leaves the [administrator view of exhausted Claude weeks](#administrator-view-of-claude-limits) unchanged.

**Returning to live percentages.** Watch checks stored enrollment and window times on every read. A drop below three immediately switches the next answer to bands. A row can return to live figures only at a quarter boundary, once every measured window in that row has started under continuous verified enrollment of at least three people. That enrollment must also cover the two minutes before the boundary, and Watch allows for a provider clock up to a minute ahead. A Claude limit has no reset time until its first use. Watch then assumes the window is as old as it can be, so the row returns only after a full period with that enrollment. In a band, an unused limit looks like any other. One older subscription can keep a weekly row in bands for a week while a session row returns to live figures sooner. Missing enrollment evidence keeps the bands. A missing, failed or ambiguous closing capture gives no report.

**Live rows.** The latest regular capture and its measured observations must be less than two minutes old. The first reset, rounded down to a minute, retires the whole row. The page can show the refill amount only when all measured subscriptions reset together. The next reset covers only limits that have a reset time. A row without any says so. A new subscription must qualify at a quarter close before contributing to a live row.

### Administrator view of Claude limits

Only Gateway can call `watch::claude-weeks {}`. The Models page calls `gateway::team::claude-weeks {}` independently of Health. Both functions refuse observers. Keep the engine and console restricted to administrators and trace payloads off. The functions check the caller names assigned by iii. They rely on that engine boundary for administrator access.

Watch uses the latest regular reading from the last two minutes. A failed capture, missing monitoring or an expired report cannot supply a previous result. An account with missing or inconsistent readings makes the report incomplete. The report counts each affected account once across its models. A separate list counts resets by family and minute without linking the two weekly times for any account. A missing time stays unknown. Neither list carries account identifiers. An administrator who already knows a reset schedule could recognise an account, especially in a small group.

### Availability level

The level is the one exception to auditing inputs for publication. It can reveal threshold crossings in a draw-rate projection. The page shows no distance to a threshold. Rate-window balances enter the projection alongside quota and spend balances. Router health, 429 retry holds, reservations, busy streams and stream limits never enter the level.

Watch projects each account’s windows separately at completed UTC quarter ends. Only the regular capture for that close determines which accounts and windows are present, connected and fresh, and whether their limits have reset. A later minute cannot change a past projection. Let `R` be the time from a close to that window’s next reset. Let `T` be remaining capacity divided by average draw per millisecond since that window’s last reset. Zero draw gives infinite `T`. A fresh, connected account’s `fixed` window without a reset keeps its reported balance. Zero gives `exhausted` and a positive balance gives `ok` because the draw rate cannot yet be projected. A reported fixed reset at or before the close restores full capacity. A verified daily or monthly reset between the observation and the close, including the close itself, also restores full capacity. The previous balance can be empty. A reset that predates the observation or fails calendar validation leaves the calendar window `unknown`.

The same freshness rule applies to every route and window, idle or active. Each observation must be less than two minutes old at the close. When a cycle starts exactly at the close, no time has elapsed to estimate a draw rate or project a shortfall. Any positive balance gives `ok`, even if the first request has already used part of the allowance. Zero remaining gives `exhausted`. A fresh fixed window with a full allowance stays `ok` at first use and expiry. Watch checks each route’s own timestamp independently. A connected flag alone cannot turn stale or missing evidence into capacity. Compare without rounding. A shortfall means `T < R`.

| Window candidate | Rule in priority order |
| --- | --- |
| `exhausted` | Zero remaining at the close, or a shortfall with `T` at most 60,000 ms |
| `tight` | A shortfall with `T` at most 48 hours. While the provider’s confirmed level is `tight`, `limited` or `exhausted`, also keep this candidate until `T > 1.25 × R` or `T > 60 hours`. |
| `ok` | Any other valid projection |

Each account takes its worst window, in order from `exhausted` to `tight`, `unknown` and `ok`. A stale or invalid window, a missing window set or a disconnected route contributes `unknown`. A `tight` or `exhausted` sibling wins over that uncertainty. A shared limit constrains every account it covers.

Every account participates in the provider ranking. The provider prefers `ok`, then `tight`, then `limited`, then `unknown`, then `exhausted`. For example, spending the last request on one account while another is disconnected gives an `unknown` candidate.

For Claude, `limited` means an exhausted account still has a configured model that may work as a [last resort](https://github.com/JustYannicc/iii-workers/blob/main/workers/gateway/src/routing/README.md#claude-subscriptions). Its empty weeks must all belong to other model families. Shared subscriptions, unnamed counters, unrecognised models and a projected shortfall alone cannot establish this. When both the Opus and Sonnet weeks are empty, a known model outside both families can still qualify. The level never says whether a request took this path.

Watch uses spendable quota after settled charges. A week can reach zero here while the provider still reports a positive balance. Until the provider reports zero the Gateway refuses the exception. A request can also exceed the remaining balance. The level is a quota estimate.

The level changes only at a completed quarter. Each replay starts at `unknown`.

- Two consecutive quarter closes with the same provider candidate confirm a level, including `unknown`. One different candidate leaves the confirmed level unchanged. If expiry restores a depleted allowance, recovery still needs two agreeing closes.
- A missing close or loss of all usable evidence immediately sets the level to `unknown` and breaks the streak. This happens when every account is disconnected, unavailable or lacks a fresh, valid window. A partial balance at zero elapsed time still counts as fresh evidence.

Separately, a failed minute capture can cause the provider list to disappear if the last successful inventory reaches two minutes of age.

### What this leaks

A change between known levels can reflect a change in which accounts are available even if draw stays constant. Recovery from `tight`, `limited` or `exhausted` to `ok` after expiry can reveal when a window began to the quarter hour if the reader knows which window constrained the provider, its duration and the confirmation delay. Provider aggregation can hide that recovery. This disclosure falls under the level exception and still needs the owner’s confirmation.

Version 1 accepts a separate limit of the 192-close replay. If the provider’s candidate alternates for more than 46 hours without two consecutive closes agreeing, the last confirming pair can eventually fall outside the replay. When it does, the newest close may decide the result on its own. Agreement with the preceding close can preserve the previous level. Disagreement can leave no confirming pair and publish `unknown`, even if every candidate was known. This can reveal a single threshold crossing at one close without the usual two-close confirmation.

Returning `unknown` whenever the replay contains no agreeing pair already produces this result. The newest close itself can decide whether a pair exists. Preventing this disclosure would require carrying the confirmed level across reads.

### Inputs to the level

Each read replays at most the latest 192 completed quarter ends (48 hours), starting without a confirmed level. Earlier confirmations have no effect. If the projection stays in the recovery band for the whole replay, an older `tight` can therefore clear even without crossing the recovery threshold. No previous answer is stored.

The last reset is the next reset minus the window period. Watch checks calendar boundaries in the declared time zone. Unknown schedules and active cycles older than 36 days give `unknown`. The 48-hour cap limits the observations read, while each draw rate still uses elapsed time since that window’s reset.

For a quarter ending at `end`, use the last regular capture in `(end − 60,000 ms, end]`. A capture at 14:59:15 represents the close at 15:00:00. An extra capture cannot replace a missing regular reading. All observations must be at or before the capture. Every route and window must have been observed in `(end − 120,000 ms, end]`, including active balances. The live inventory supplies account counts and identifies the applicable calendar schedule separately.

Average draw per millisecond is `(limit − remaining) / (end − last reset)`. Watch takes both figures from the close and assumes that limit applied at reset. The dashboard calculation is separate from the minute simulation used by the monitor.

## Capacity forecast

The internal, read-only `watch::forecast` answers the gateway only, the same way `watch::status` does, for the gateway's dashboard. Only administrators can reach iii. Team members reach only the model endpoint, which carries no iii function. Other callers get `ForecastRefused`, and agents are denied it.

- **Input:** `{teamSizes}`, the people to add beyond current enrolment, one stage each: `[8, 12]` plans for current enrolment plus 8, then plus 20. They must be ascending and distinct, at most eight, each from 1 to 1000. Any other input is refused before anything is read, and the refusal does not repeat the values.
- **Pool limit** — Watch checks the latest verified capture after checking the caller and before taking the shared slot. The page sends `singleAddition: true` for both the current forecast and a single addition. Exact placement covers up to 50 more people through 68 windows or 35 from 69 through 94. Without that field, or with multiple stages, the sum of additions is still limited to 20 or 8 respectively. A larger request returns `ForecastAdditionLimit` with the applicable `maxAdded` unless the caller accepts a weekly minimum for one addition. Above 94 windows the existing per-stage input range remains available without a timing guarantee. For a managed pool, [stop and upgrade the whole set together](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/release.md#5-rehearse-replacement-and-rollback). Use `singleAddition` and `minimumAccounts` only with a Watch version that understands them.
- **Answer:** `maxAdded` gives the exact placement limit. The rest is the planner's projection from `readProject`. The first stage is current enrolment and each later stage adds the next size. Per provider it gives `paid`, `healthy`, `quality` (`learning`, `ready` or `review`), the planner's fixed `reason`, `required`, `additional` and `monthlyUsd`. Per stage it gives the headcount and costs.
- **Held back:** the figures derived from measured usage (`baseline`, `demand`, `weeklyGap`, `peakGap`, `bindingAt`) are null. Next to the usage report's totals, an exact figure can let a reader work out what one or two people used. The one switch is `EXACT_FIGURES` in `src/capacity-forecast.ts`. It holds back the figures, not everything they shape: `required` at sizes the caller chooses steps where demand crosses an account, so an administrator asking many sizes can narrow the demand per person.
- **Withheld evidence:** stale, incomplete or missing evidence reads as the planner's own `learning` state with its reason.
- **Use no account has room for:** a Claude pool can get a reason instead of a count, see [several requests in one reading](#several-requests-in-one-reading).
- **Failures:** a failed read, an unexpected answer or a read past 20 seconds is `ForecastUnavailable` with fixed text. One read runs at a time: another request meanwhile gets `ForecastBusy`. Without `POOL_WATCH_CONFIG_FILE` every request is `ForecastUnavailable`.
- **Wide event:** only `forecast`, set to `ok`, `refused`, `busy` or `unavailable`. Never the sizes asked, the answer or a failure's words.

### After a stop

A short gap costs nothing where the readings around it show what was used in it, see [below](#a-gap-of-up-to-half-an-hour). Any other two readings two minutes or more apart, or a quarter hour without a sealed record, make their week incomplete. Every restart causes the second. If only the step between two complete weeks is missing, both stay complete and belong to different runs. An incomplete week proves nothing, so Watch plans each unbroken run of two or more complete weeks as if it were the whole history:

- **Forecast:** the highest account count of the runs, shown as a minimum (**≥**). The exact count returns when the incomplete week leaves the last four.
- **Gauge:** the strictest run, always marked as an upper bound. Its count of weeks adds up all runs, so four weeks can mean two runs of two.
- **Warnings:** a new reserve warning comes only from a run that ends with the last calendar week, and only if the planner would send it for that run. A run never warns where the full history has an answer and would not warn. Both can warn about the last two weeks although today’s accounts are enough, for example after the team shrank. After an account joined or left, the full history gives no answer, so a run can warn then. Open reserve and budget warnings stay open.
- **Fewer than three people, or a metered project:** no bound. Both stay in learning.
- **Reason:** a reader that asks for `gaps: true` gets “Some minutes of the last four weeks are missing from the record” in the forecast and `gap: true` on the dial. While an account gives no reading, the forecast adds that one can’t be read now. That covers a restart, a quarter hour nobody recorded and an [account that was not read](#an-account-that-was-not-read) or was signed out. If the provider’s requests were refused in those weeks, the reason speaks of that instead. Any other reader gets the words for refused work in both cases, as before. So does everybody where no minute is missing but a team joined within the four weeks, or a limit in use had no reset date when a week closed.

For a run that other weeks follow, Watch estimates no use after its last reading. A run compares its use per week and per limit period with the limits, so a shortage that only the minute replay finds is missing from the minimum. Two incomplete weeks, or a stop across a week boundary, can leave no run of two weeks, and the forecast then stays in learning. The last week also counts as incomplete until its last quarters are sealed.

### A gap of up to half an hour

One lost minute, a short restart of the database or a planned stop leaves the exact count and the gauge as they are, if on every Claude or Codex account of the provider the readings before and after the gap belong together. Watch then fills the missing minutes for the plan with the last balances, and what the balances lost counts in the first minute after the gap. The stored minutes do not change.

- **A limit that did not end in the gap** proves all of its use by what it lost, however long the gap was.
- **A limit that ended in it** can have been used after its last reading, and no reading shows that. What the account’s other limit lost across the gap tells how much: the five hours for a week, the common week for five hours. Watch multiplies it by what one point of the other limit cost in this period, and counts rounding against the pool. A week for a single model family can’t be told that way, since other models use the five hours too, so it only passes if the account did nothing. It never adds more than the last reading left. **This is the only place where Watch converts one limit into another.** Percentages of different ceilings are no common amount. Here both belong to one account and one period, and the result can only add use. If another gap leaves only a minimum, this part is left out of it, since a minimum must never be more than the team needs.
- **The gap** ends with the first minute that has every account again. All gaps within five hours together may last half an hour. That is a tenth of five hours, so if the work of that time never came, it is half of a reserve of 20% at an even pace.

It stays a bound, as described above, if

- an account came, went, changed its plan or is not back, a balance rose without its date passing, or a date does not fit
- both limits of an account ended in the gap, the other one is missing, or it fell although less than two points of it were used in that period
- one account lost more across the gap than the reserve leaves on an account
- the gap touches the end of a calendar week
- the quarters without a sealed record are more than four in a row, or the readings don’t show that there was room in them

**What the last point means:** a restart leaves quarters without a seal, and Watch can’t see in them whether a request was refused. It takes them as quarters in which nobody was refused _for lack of room_ if two accounts could take a request for every model in each stored minute, from the last reading before them to the first one after, each with a tenth of every limit left after everything booked and reserved, if no two accounts stopped taking requests between two readings, and if no two used up all they had left before a limit ended in the gap. That does not show that nobody was refused for another reason. The same evidence counts beside a single lost minute. A quarter without a seal away from any gap stays missing.

**What can still make the count too low:** use hidden by whole percents on a limit that ended, up to one point of the other limit, and a refill of less than a tenth ahead of its date, which looks like a [booking](#large-requests-within-five-hours). Use beside the pool can’t be told apart from the pool’s own and counts as use, as in every other minute.

### An account that was not read

An answer from Claude or Codex can be up to 71 seconds old at the capture. If a limit ends in between, that minute stores no balance of the account, because the old one says nothing about the new period. The plan then uses the last stored minute that has the account. A limit whose date has passed counts as whole, and any other keeps its balance and the time of its real answer. The stored minute does not change.

This fills one missing minute. It fills a second one in a row only if the account is still connected and one of its limits ended after its last answer. A Codex limit may have ended up to five seconds before that answer, since its date can be a little early. A filled minute never stands in for the next, and this way fills nothing a minute and a half or more after the last capture. Otherwise the account counts as not read.

An account can also wait after its provider refused a request. Its use and its limits are still read then, so for Claude and Codex the exact plan counts it as always:

- **While it waits,** the plan leaves it only the work that was measured on it, from requests that still ran. The other accounts have to carry the rest, and the same work has to fit without the waits too. If it waits again within ten minutes and took less than one percent of each limit in between, it waited in between as well. The ten minutes are a guess. A wait of hours without an empty limit can therefore raise the count or lower the gauge, since the pool really had less to give. A gauge that suddenly falls after an account waited for hours is right for those hours, but one such day is no reason to buy more accounts. Look again once that week has left the last four.
- **An empty limit** is another matter. While less than one percent of the five hours or of the common week is left, a wait changes nothing in the plan. It follows from the work, and with more accounts the limit might not have run empty. In 569 plans of made-up pools whose limits really ran empty, the count was too low in 23: by one account in 19 and by two in 4, those four all for a team twice as large. Ignoring the wait gives the same. The gauge shows it: in the 8 pools whose count was too low for the team they had, it stood at 0% seven times and at 7% once. If it stays that low after you add the accounts the forecast names, look again after a week.
- **In the newest minute** it still counts as one of the pool’s accounts, however long it waits. Only the forecast’s “healthy” leaves it out: that says how many take a request now. While a provider refuses an account for days, the gauge can therefore show more than there is and the forecast can name too few accounts, until the closed weeks hold those days. The operator report doesn’t name such an account either.
- **Bounds don’t see waits.** A [minimum](#weekly-minimum) after refused requests or [after a stop](#after-a-stop), and the gauge’s upper bound beside it, count the waiting account with everything it has left. If a person got the refusal, that work is missing from the readings, and the forecast is such a minimum.
- **A provider can refuse all of an account’s models** for a limit that Watch has no name for. Stored, that looks like a wait.
- **Other providers,** and Codex accounts with other limits than percentages of five hours and a week, keep a stricter rule. An account gets no work in a minute in which it waits, and in the newest minute it counts as missing.

In a pool right at its limit the gauge can be missing now and then: the searches for the number of accounts and for the spare share can disagree there, and Watch then shows no gauge.

What an account used between its last answer and the end of a period is estimated from the rest of that period. A single very large request in exactly that minute can be missed. In 14 made-up pairs of pools, once read with answers up to 71 seconds old and once at every capture, this never cost an account: five-hour use came out at most 0.05% too low.

**While an account is signed out** or out of the pool, there is no dial and no exact count, at most a minimum. The forecast says “Restore disconnected accounts before sizing more capacity”. The dial counts the account as `disconnected` for a reader that asks for `gaps: true`, and stays without a reason for any other. An account left out because of [paid use](#operations-channel) counts as not read instead.

An account can lack a usable reading for longer, or for weeks when its provider reports other limits than the declaration names. The others keep their figures:

- **Percentages** cover the accounts that were read and say how many that is.
- **Forecast:** a minimum (**≥**), and **healthy** counts only the accounts read. The highest count wins from two kinds of plan. Weeks in which every account was read are planned as usual, with the last reading that has them all. For Claude and Codex, Watch also plans the other accounts alone over all weeks.
- **Gauge:** an upper bound that names the missing accounts. A missing account counts with its whole allowance and without its use, so the figures can only promise too much spare quota, never ask for too many accounts. For the same reason these plans leave out growth: work that moved from the missing account to the others would look like it. A shorter or model-specific limit binds the others only if the missing account had that limit when it was last read. An account missing earlier in the four weeks makes the figures a bound too, but only one missing now is counted on the page.
- **Warnings:** none from a plan without every account. Open ones stay open.
- **Fewer than three people:** no bound. The gauge gives the number of accounts not read.

For other providers, only weeks in which every account was read count.

### An account without a weekly limit

Some Claude Team seats have a five-hour limit and a week for single models such as Fable, but none for all models. The plan counts in weeks, and no reading tells what a session of such a seat is worth in them. So Watch keeps the seat apart: the plan leaves out its limits and its use, as if the pool did not have it. The other accounts keep the figures they would have without it.

- **Forecast:** the count for the people enrolled now, for the other accounts. It holds while the seat goes on doing its share. A larger team gets the reason instead of a count, because the work of the seat is missing from the use per person. The same goes for today’s team once it is about a tenth larger than the average team of each complete week: **The team grew beside an account without a weekly limit** stays until a week with the new team is complete. Less growth is enough if the seats did much of the work: what the figures cannot show may take at most half of the reserve. Watch measures that share by the five-hour limits, as if a session were worth the same on every account. On a larger plan it is worth more, and with a seat of more than about twice the size the missing work can take more than that half. There is no monthly cost, since the price of the seat is not known.
- **Gauge:** the figures of the others, and how many accounts are kept apart.
- **Warnings:** about the reserve as for a pool without the seat, also while the team has outgrown the figures. There is none about the budget while a seat is kept apart.
- **Recognised by its limits** in the stored readings: a five-hour limit and a week for a model, without one for all models. A seat that gets such a week stays apart until the older readings leave the history, after 36 days. An account without any limit was [not read](#an-account-that-was-not-read).
- **Once the seat is gone,** not connected or unread for an hour, others do its work. The weeks until then do not show that, so Claude starts over with **learning**. After you remove the seat it has figures again when two weeks are complete. While it is still there but signed out, the forecast treats it like any account that is not connected. When it is back, the earlier weeks count again at once.
- **Only such seats:** no figures, and the reason **No Claude account has a weekly limit for all models**.
- **Named in the prices as the account that new ones equal:** it cannot be copied, so there is a count only while the other accounts are enough.

Both reads give the number as `apart`, to a caller that sends `apart: true`. Any other gets no figures for Claude while a seat is kept apart.

### Weekly minimum

The administrator page also sends `minimumAccounts: true`. Watch returns `maxWithMinimum: 1000` for a single addition or the initial read. Above the exact limit, Watch checks the same inventory and history but skips placement for both current and proposed enrolment. Within the limit it can show a minimum alongside a review when the search actually ran out of attempts at 256 extra accounts. A blocked trial or a later stage inheriting an exhausted budget is insufficient, except for [several requests in one reading](#several-requests-in-one-reading). Older clients receive the previous fields and refusals.

With `exactNotComputed: true`, the provider has no required count, additional count or price. An optional `minimumAccounts` is a lower bound on total accounts, assuming the current accounts stay and additions copy the verified reference subscription. The stage has no cost. Never buy from this figure alone. Routing, bursts, reservations and other limits can require more accounts or prevent placement altogether.

When a final account limit prevented service, Watch cannot measure the refused work. The page can still show a minimum from measured work alone. It uses the highest measured weekly rate per person without extrapolating growth. Adding missing work to an earlier week can break a rising trend. An outage recorded as a failed request leaves this calculation unchanged.

A gauge reader that asks for `largeRequests: true` can receive a row with that mark, for a Codex pool with [large requests](#large-requests-within-five-hours). There the dial is an estimate that can be off either way, and `additional` and `additionalAtZero` are 0 or 1: whether accounts are missing, never how many. Any other reader gets an unavailable row, and a forecast reader without the same option gets no number. A gauge reader that asks for `bounds: true` can receive `upperBound: true`. This section describes the bound after refused requests. [After a stop](#after-a-stop) a run also counts limits shorter than a week, and a shortage it finds is not rounded down. After a refusal the dial rounds spare quota up to a whole percent using verified weekly supply. Shorter limits, routing and refused work can leave less spare. A red count is the minimum number of **additional** accounts even with zero reserve. The monitor can warn when the weekly minimum alone exceeds current supply at the configured reserve. It publishes no refusal count or price for this warning. An older gauge reader gets an unavailable row. Once the last affected week leaves the training window, the ordinary growth calculation resumes.

For a complete demand history, Watch uses the same projected weekly rate and exact fractions as replay. It counts each weekly bucket once. For Claude, it also checks each seven-day limit against eligible accounts, carrying parts of a cycle across weeks and taking the largest constraint. It rounds each rate down to tenths of the reference allowance per person **before** scaling to the requested headcount and applying the reserve. It rounds a positive shortfall up to whole extra accounts. Reducing the rate can only lower this minimum. When the current inventory covers a positive rounded rate, the minimum is one account, regardless of how many are paid for. A rate below one tenth per person gives the same dash as zero. Shared weeks, metered or mixed billing, missing templates and unverified evidence also give no figure.

The minimum is withheld below three people enrolled now or at any point in the provider's training weeks. Watch checks enrolment at every change. This is a pool forecast. It cannot certify three active contributors as the token usage report does. Even one person's activity can drive the rounded figure in a larger pool. Different sizes and changes to current enrolment scale the same rounded rate while the training evidence and reference subscription stay fixed. An administrator can infer that coarse rate. New training evidence can move it across a rounding boundary. Exact forecasts retain their existing disclosure limits.

### Planning resources

The capacity forecast, spare capacity gauges and minute monitor share one planning slot in the Watch process. Before asking for the slot, the monitor writes its capacity sample to the heartbeat file or hands it to the independent sender. The sender writes the file on its own five-second cycle. The plan uses the same time bound and regular capture as that sample. It gets the next turn after any running read, even if an administrator keeps asking. Page requests never queue. A competing forecast gets `ForecastBusy` and a competing gauge gets `GaugeFailure` with reason `busy`. Gateway waits ten seconds and retries once within the original 25-second page deadline.

Watch allows 20 seconds per page read, including the forecast size check. The monitor has 25 seconds once admitted, so it can spend up to 20 seconds waiting for a page and 25 seconds planning, plus thread shutdown and other tick work. Each plan reads a fresh snapshot in a new thread. Watch waits for that thread to exit before admitting another. The thread gets only `POOL_NAME` and `POOL_WATCH_ALIAS_FILE` in its environment and opens one read-only connection with a 15-second statement timeout. Watch allows 14 seconds each for the enrollment and Ledger readers so their failures can be reported before the database timeout. Each additional forecast stage can replay a provider's history for several account counts, up to 256 added accounts. Try fewer stages if a forecast times out.

Watch starts 36 days before the most recent UTC quarter-hour boundary and reads through the current partial quarter. It verifies every capture, including extra samples at resets, in timestamp order in pages of 128. It keeps the last observations per counter and compares adjacent minutes. Replay uses the original routes, reservations, occupancy and verified selector order. It never drops a minute to fit a limit.

**Before setup, count each provider account once and add its distinct quota windows.** The 36-day storage budget fits up to 40 accounts and 108 windows at one capture per minute. The measured Linux timing limit below is lower. Count identical windows once across models of the same account. Ten accounts with six windows and four with two use 68. With 16 six-window accounts and six two-window accounts the total is 108. Nineteen six-window accounts exceed it (114). Thirty use 180 and exceed the budget.

The minute tick reports `planningWarning` as `windows` or `accounts` from the first measured inventory above that budget. Planning continues while the actual history fits. The warning projects the current inventory at the regular cadence. Additional captures, changes to the inventory and earlier history still count against the actual read. An unavailable account cannot tell Watch how many windows it will have when it reconnects.

Watch writes version 2 captures. Each account's observations and bucket aliases are linked to the models that use them, in route order. Conflicting observations stay distinct. Known Claude counters also carry their window names. The names alone establish no model applicability. Watch compresses the layout separately from the observation times and balances. Each slot and window timestamp stays at `routes[*].observedAt` so earlier restore checks enforce the cutoff. The proof covers the full payload and selector order. The reader still accepts unversioned captures, counting each stored route and its windows. Unknown versions and invalid proofs stop the read with `invalid_watch_capture`. Upgrade readers before enabling the new writer. A pre-v2 Watch cannot read v2 measurements. See [rollback](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/release.md#5-rehearse-replacement-and-rollback).

| Enforced limit per plan | What fits |
| --- | --- |
| 64,800 captures | One per minute plus about 25% extra in the planning range |
| 2,074,200 account observations and 5,600,340 window observations | 51,855 minutes at 40 accounts and 108 windows. Extra captures count too. |
| Eight model routes per provider account, 128 UTF-8 bytes per model name | The collector refuses the whole capture and logs `watch_capture_refused` with `models_per_account` or `model_label_bytes`. |
| 128 KiB each for the uncompressed layout and for the full stored row including proof | The collector logs `capture_bytes` if either exceeds the bound. Each planning page holds at most 16 MiB of stored input text. |
| 128 distinct providers including pricing, 1 MiB of stored policy | Counts retired providers still in history. Each provider can appear once per stage in the reply. |
| 65,536 enrollment intervals with 16 MiB of team labels | Over one change per minute across all teams, including the counts already in force at the start |
| 3,456 sealed quarters with 96 MiB of certificate and cell JSON | About 28 KiB per quarter across all teams and models |
| V8 worker limits of 1,280 MiB old generation and 32 MiB young generation | Watch refuses to start the read if process flags raise the effective heap ceiling above 1,376 MiB. Native buffers and the rest of the process are outside these limits. |

These are refusal thresholds. A read can hit the heap or time limit first. A failed read gives no partial estimate. Check the minute tick's wide event for `planningFailure` set to `size_limit` or `timeout`. For a size refusal, `planningLimit` names the bound, such as `windows`, `accounts`, `capture_bytes` or `heap`. On either failure, `watch.planningAvailable` is false. Budget and reserve warnings get no new evidence of a breach or recovery. Other alarms still run and the next minute retries.

With or without delivery, two consecutive failed checks in the same monitor generation set `healthy` to false. This includes an unavailable plan, an error reading failure counts, a failed incident write or a skipped alarm evaluation. An unsealed quarter provides no failure-rate evidence and cannot advance recovery. An empty result by itself is not a failed check. The first complete check restores the current capacity result. Neither correction advances `checkedAt`. A check that cannot publish a sample leaves the old one to expire.

For repeated size refusals, check the number of captures, accounts and windows, the stored sizes and any Node heap flags. Check for unintended extra sampling or duplicate routes before increasing capacity. More host RAM alone will not raise the limits. A larger workload needs a build with limits verified against that workload. For repeated timeouts, check database and CPU load, then allow more processor capacity.

### Sizing Watch

### Sizing Watch on Linux

Give Watch **two schedulable vCPUs on distinct cores and 2,048 MiB**. Budget separately for PostgreSQL and every other service. A forecast can take about ten seconds because each read starts a new thread and replays the history. Larger additions can require more trial account counts, so Watch limits how many added people it tries to place per read.

With independent quota replay, the slowest cold **Plan** calls for 50 more people took 13.494 seconds at 68 windows and 13.915 seconds on 30 independent weekly routes. At 94 windows, 35 more people took up to 14.247 seconds, 36 took 15.465 seconds and 50 took 18.279 seconds. These measurements include Gateway and Watch handlers, admission and publication, excluding browser and network time. The histories start with five people. Work also depends on historical enrolment, routing and holds. A shared or reserved counter can require the slower general replay.

The earlier measurements below used the previous replay and smaller additions. Both series used Node 26 and PostgreSQL 18 on Ubuntu 24.04 with 36 days of synthetic minute captures plus the current partial quarter. Times are in seconds. Opening Models reads gauges alongside status. Show forecast reads current enrolment. Plan adds the number in that row in a single stage. The monitor time starts at admission.

| CPU | Windows | Addition tested | First gauges | Show forecast | Plan | Monitor |
| --- | --: | --: | --: | --: | --: | --: |
| Xeon 6975P-C | 68 | 20 | 7.60 | 6.08 | 9.05 | 6.39 |
| EPYC 7763 | 68 | 20 | 11.61 | 9.94 | 15.41 | 10.95 |
| EPYC 9V74 | 68 | 20 | 8.56 | 6.90 | 10.76 | 7.34 |
| Xeon 8573C | 68 | 20 | 9.38 | 7.58 | 11.59 | 8.09 |
| Xeon 6975P-C | 94 | 8 | 8.89 | 7.11 | 8.79 | 7.69 |
| EPYC 7763 | 94 | 8 | 14.78 | 12.33 | 14.38 | 13.33 |
| EPYC 9V74 | 94 | 8 | 10.70 | 8.60 | 10.73 | 9.29 |
| Xeon 8573C | 94 | 8 | 12.50 | 9.67 | 12.58 | 10.73 |

Ten Claude accounts sharing six counters each across two models, plus four Codex accounts with two each, use 68 windows. Fourteen plus five use 94. With Fable as a seventh counter on every Claude account, the same pools use 78 and 108 windows respectively. Count distinct windows on your own accounts. A one-vCPU trial on an EPYC 9V45 with the earlier planner at 68 windows took 11.4 seconds for gauges, 9.4 for Show and 12.6 for eight more people. Leave room for simultaneous service work.

On the EPYC 7763 at 68 windows, adding 20 people in two stages (`[8, 12]`) took up to 15.6 seconds. That left 4.4 seconds before Watch's 20-second deadline. At 94 windows the first gauges took up to 14.8 seconds. A slower or busier host can time out on the largest question.

**After setup**, time opening Models until gauges appear, then time **Show forecast** and **Plan** separately with the largest allowed addition. Repeat after a restart with full history and fresh readings. A learning result skips work. If a plan runs close to the deadline, ask about fewer people at a time. If even the gauges or current forecast are slow with the slot free, give Watch more CPU or use a smaller pool.

#### Planning warnings on this machine

Keep the Watch health file private to administrators. Its optional `planningWarning` is advisory. It never changes `healthy` or `deliveryFailed`, sends a notice, opens an incident or refuses a forecast. Follow the same [heartbeat alarm rules](#operations-channel) whether the warning appears or not. Only a fresh Watch reading resets the 120-second clock. The minute tick reports before planning, so a new timing result normally appears in the next minute's file. The delivery service can take another five seconds to write it.

- Above the last [forecast size tier](#capacity-forecast) (94 distinct quota windows), run the **After setup** check above. Watch shows a sizing note before planning. Three consecutive ready plans below 12.5 seconds at that size or larger retire it. Growth beyond the size demonstrated on this machine brings the note back. If you shrink the pool, Watch waits for three ready readings within the tested or demonstrated size before removing the note. Restarting Watch or turning off sampling discards this evidence.
- At **any size**, Watch warns when two plans in three minutes take at least 15 seconds each, one takes at least 17.5 seconds, or one reaches its 25-second deadline. The message gives a rounded time from the triggering plans. Give Watch more CPU or reduce the number of accounts. If the timing is old and Watch cannot confirm recovery, check the monitor and database.
- Watch measures elapsed time from admission through the scheduled read. Waiting for a page, reading the gauges and asking for a forecast do not count. Three consecutive fresh, complete, ready plans under 12.5 seconds clear a timing warning. A skipped minute, repeated reading, failure or learning result cannot prove recovery.
- A separate note warns when the inventory would outgrow the [history budget](#planning-resources) at one capture per minute. More CPU cannot make that history fit. Reduce accounts or quota windows. Three complete readings within budget clear this note.

These readings cannot guarantee page speed. A larger forecast, a busy machine or a slow database can cause a timeout before Watch sees a pattern.

### Storage measurements on a larger host

At 108 windows peak resident memory was 1,282 MiB. These measurements illustrate storage capacity on a different machine.

These cold reads used Node 26 and PostgreSQL 18 on a shared 18-core host. Each read covered 36 days of synthetic minute captures plus the current partial quarter. The weekly rows had three providers, one model and one independent weekly window per account, with weekday demand. The weekly measurements used a compact prototype with a numeric timestamp array. The mixed measurements include the field names needed for rollback. The mixed rows combined six-window Claude accounts with two-window Codex accounts. They incurred debits every minute and every other minute respectively. The forecast used current enrollment only.

| Accounts | Windows | Models per account | Tick wall time | Tick CPU | Forecast time | Gauge time | Peak old generation | Peak RSS |
| --- | --: | --: | --: | --: | --: | --: | --: | --: |
| 9 weekly | 9 | 1 | 2.46 s | 3.49 s | 2.37 s | — | 344 MiB | 588 MiB |
| 14 weekly | 14 | 1 | 3.42 s | 4.61 s | 3.56 s | — | 445 MiB | 699 MiB |
| 19 weekly | 19 | 1 | 5.00 s | 6.58 s | 5.07 s | — | 541 MiB | 807 MiB |
| 30 weekly | 30 | 1 | 7.82 s | 9.60 s | 7.88 s | — | 777 MiB | 1,063 MiB |
| 10 + 4 | 68 | 1 | 8.58 s | 8.66 s | 6.64 s | 7.45 s | 555 MiB | 877 MiB |
| 10 + 4 | 68 | 4 | 5.12 s | 5.99 s | 5.25 s | 5.66 s | 455 MiB | 779 MiB |
| 10 + 4 | 68 | 8 | 7.51 s | 8.73 s | 6.23 s | 6.13 s | 493 MiB | 898 MiB |
| 16 + 6 | 108 | 8 | 8.64 s | 10.92 s | 9.15 s | 10.36 s | 846 MiB | 1,282 MiB |

Each column shows its maximum across the measured runs. Dashes mean unmeasured. CPU includes the planning thread and garbage collection and excludes PostgreSQL. Old generation sums non-young V8 spaces sampled at garbage collections, rounded up. RSS covers the process.

At 108 windows and eight models, two ticks took 8.56–8.64 seconds of the 25 available. In three reads of each page, the slowest page took 10.36 seconds of 20. Old generation reached 66.1% of 1,280 MiB. The forecast can approach its deadline under contention. At 120 windows and one model, the forecast took 17.65 seconds under load and 10.35–13.23 seconds in three separate runs. With eight models, peak old generation rose from 846 MiB at 108 windows to 915 MiB at 114 and 947 MiB at 120.

At 68 windows, sample rows with 16-byte model names used 8,726, 9,102 and 9,579 bytes including proof at one, four and eight models. Names and selector positions still take space. The 68 balances are stored once in each case. Shared-host load and eligibility for replay affect timing. These mixed runs predate support for six-window Claude accounts and left those accounts in learning. See [Claude subscription counters](#claude-subscription-counters) for measurements with both providers sized.

If a new minute arrives while the previous check is still running, Watch samples capacity and publishes a fresh heartbeat. It skips alarm evaluation for that minute and records `watch.skipped` as `previous run still running`. It never queues or replays the skipped evaluation. Two consecutive skips set `healthy` to false until a full check succeeds.

The monitor and dashboard planner need SELECT on `watch_policy`, `watch_alias_scope`, `watch_readings`, `access_enrollment`, `access_enrollment_status` and `ledger_intervals`. A missing grant makes the read unavailable. Access shares verified enrollment changes, verification status and the last recovery cutoff through views. Watch cannot read the raw enrollment table, directory or audit.

Before the first observation, while no members are enrolled or when Access cannot verify enrollment history, both panels withhold all figures. Only the last case calls for investigating the directory and backups before using `pools admin rebaseline-enrollment`. Recovery excludes earlier enrollment and any week crossing the cutoff. Sizing needs at least two complete comparable local weeks after recovery, plus the remainder of the week in which tracking restarted if it was already underway. A fresh quota reading is still required.

## Projected spare capacity

The gateway reads `watch::gauges` with `{}`. This internal read uses the current pool only. It uses the same [planning slot](#planning-resources), read-only grants and deadline as the forecast. A gauge read while the slot is taken gets `GaugeFailure` with reason `busy`. A different worker gets `refused`. A planning deadline gives `timeout`. Missing configuration and other errors give `unavailable`.

Watch replays two to four complete comparable weeks at current enrolment against the existing inventory. While one of the last four weeks is incomplete, the gauge shows the strictest reading of the [unbroken runs](#after-a-stop) and marks it as an upper bound. The spare percentage is the largest whole share of each limit that replay can hold back while still serving the projected demand. The first failing point above it shows the constraint. At 100% no window binds. The marker also shows whole points. Watch tests the exact configured reserve even if a fractional miss is smaller than one point. A weekly miss takes precedence at a tie. A reset miss names the historical window start and a routing miss the historical minute. Neither predicts a future failure time. A weekly bound has no single timestamp. If demand cannot fit even with no reserve, the gauge reads zero. The two extra account counts come from sizing at the configured reserve and at zero. Unverified additions never count as a shortfall.

Only scheduled captures advance the reading. `waiting` means no capture yet, `learning` too little complete history, and `unavailable` an incomplete inventory or a plan Watch cannot verify. A figure for Claude or Codex expires when the oldest answer behind it is 120 seconds old, but not before the next capture is due, 86 seconds after the last one. Any other figure expires at the first reset or when the oldest contributing route or window observation reaches 120 seconds. A stale reading has no figures. Two or three complete weeks give a limited estimate and four unbroken ones give the full history. These are quota projections. No output token rate is measured.

With `{ "live": true }` Watch can reuse one ordinary projection per process. `projectedAt` gives its original snapshot time. The replay lasts at most 15 minutes and never crosses the next quota reset or local week boundary. Resets and first uses of Claude do not end it, nor those of Codex where Watch [counts each limit by itself](#claude-subscription-counters): they change nothing in the projection, and a new `projectedAt` would show that somebody has just started. Each refresh checks the generation, policy, prices, enrolment history, account inventory, health, routing eligibility and reset schedules again. It reads recent scheduled captures and up to five matching half hours. A refresh reads the recent minutes first. All periods together may supply at most 240 captures and 8 MiB of stored payloads and proofs. Extra observations count because only the verified payload identifies a scheduled capture.

If the comparison weeks exceed the remaining budget or fail verification, Watch keeps the ordinary projection and omits the speed. Callers requesting both live updates and speed receive `speedUnavailable: true` in that case. Oversized or unverifiable recent captures leave no estimate. Watch recomputes freshness and speed without taking a planning slot. A provider without a verified projection cannot gain a needle from that read.

Concurrent dashboard reads share work. A missing or invalidated projection needs a new replay, subject to the ordinary slot and deadline. If the planner is busy or the read fails, the page gets no cached figures. The timing of alarm checks and the forecast calculation are unchanged.

With `{ "subscriptions": true }`, each estimate includes the number of healthy subscriptions in the projected inventory. A shared weekly allowance counts once. This excludes hypothetical additions. Omit the option to keep the original fields.

A caller that sends `{ "speed": true }` can also receive `speed`, a whole multiple of normal quota use per enrolled person, rounded down and capped at 10. Watch reads five recent minutes and the half hour ending at the same local weekday and time in each of the last five weeks. It needs at least three comparable half hours. It counts each account’s five-hour allowance once across models, falling back to the common weekly allowance when there is no common five-hour counter. It skips intervals with missing or stale observations, resets, changed counters or enrolment, fewer than three people, or fewer than three separate increases. It discards the largest recent increase and its duration before comparing rates. Where bookings of that provider came back in the last ten minutes, it measures the first five of them, and it needs all ten. The remaining rate must reach twice the median and at least 1.25 times the highest historical rate.

Coarse counters can hide bursts. In a synthetic five-week replay with 100 starting offsets, a ten-minute rise from 0.2 to 0.8 percentage points per minute registered within three minutes at both 0.01-point and one-point resolution. It cleared within four minutes. Two-point steps missed it and five-point steps gave too little history. At each resolution there were zero speed indications in 600 steady windows and 600 windows with a single extra debit. A long answer billed in several steps can still register.

When a scheduled capture is incomplete, an `unavailable` row can include `accounts`. It counts measured accounts, unsupported slots and accounts whose quota could not be read (`unknown`) at that capture, once per account across models. For these counts `observedAt` is the capture time. Only a capture reporting unsupported slots adds `unsupported`. A failed capture, an expired one or an account that cannot be classified gives no counts. A caller that sends both `{ "accounts": true, "bounds": true }` can receive the same counts on an estimate: an upper bound [without the accounts not read](#an-account-that-was-not-read). Without both options that row stays `unavailable`. A provider without a row has no estimate.

Administrators who know who was active can narrow what one person or a pair used from changes in the projection and the usage report. Matching exact totals could reveal their usage by subtraction. The gauge publishes no underlying totals, user or account identifiers, caller fingerprints, request records or content. It neither changes which quarters qualify for usage reporting nor controls when that report appears.

### Claude subscription counters

On the larger test host with Claude planning enabled, the 108-window mixed pool used **888 MiB of worker heap** (about 69% of the 1,280 MiB old-generation limit). Its slowest page took **12.44 seconds** of the 20 available. At 68 counters those figures were 42% and under 6 seconds.

Each synthetic Claude account shared six counters across its models. Each Codex account offered one model with two counters. Both Claude families spent quota together. Watch read 36 days of history and replayed four closed weeks. All forecasts and gauges were ready with the expected account counts.

| Claude + Codex accounts | Claude models per account | Distinct counters | Tick CPU seconds | Tick wall seconds | Tick peak RSS | Peak worker heap | Slowest forecast | Slowest gauge |
| --- | --: | --: | --: | --: | --: | --: | --: | --: |
| 10 + 4 | 2 | 68 | 6.425 | 5.190 | 757 MiB | 539 MiB | 5.182 s | 5.665 s |
| 16 + 6 | 8 | 108 | 10.850 | 8.399 | 1,162 MiB | 888 MiB | 9.898 s | 12.437 s |

Each size used one cold monitor tick and three isolated reads of each page on Node 26 with PostgreSQL 18. Worker heap is the largest sampled V8 used heap across all seven runs, including young spaces. The old-generation limit is a reference for scale. Process RSS across those runs peaked at 791 MiB and 1,184 MiB respectively. CPU and RSS exclude PostgreSQL. Times vary with load.

Watch sizes Claude accounts using all reported counters, including the Opus, Sonnet, Fable, OAuth apps and Cowork weeks. A replay that runs out of any counter still fails, so a Fable week can limit the projection even when only other models are enabled. Routing lets another family's week count only once it is empty. With families used unevenly the projection is therefore usually too careful. Watch names Fable when its week is the only measured shortfall and counts only the all-model week toward weekly usage. The live pool can still serve the other models then, and once that week is empty it does so as a [last resort](https://github.com/JustYannicc/iii-workers/blob/main/workers/gateway/src/routing/README.md#claude-subscriptions). Every Claude account needs the all-model week, except a seat whose plan proves to have none. A plan without an optional counter has no such constraint. When two models share an account and only one route is healthy, Watch counts the account once and uses only the healthy route for replay.

A Claude or Codex plan can have no five-hour limit. Watch then checks only the limits that the plan reports and never fills in the missing one:

- **Health levels and the runway** use the week. In a pool with both kinds of plan, work measured on a plan without a five-hour limit stays on such plans, because its cost on a five-hour limit is unknown. Other work can use either kind. If the plans without the limit cannot take their usual work right now and another account has capacity left, even an idle one, that alone reads **learning**, not **exhausted**. The rest of the work can still run **low** or **exhausted**, and so can this work once a refill has given it a place again.
- **The forecast and dials** apply the same rule. A further account helps that work only if the `equivalentAccount` in the price policy has no five-hour limit either. Otherwise the plan reads as `review` with no account count, and the dial as unavailable, when such work does not fit. A missing five-hour limit is never counted as five-hour supply.
- **The reserve alert** does not count a missed five-hour reserve in a pool with both kinds of plan, since a plan without the limit can take that work. If it has no room left, the plan still shows the accounts needed, but only a missed weekly reserve or sustained growth raises the alert.
- **Speed** compares the week for the whole provider as soon as one account has no five-hour limit.

When an account gains or loses the limit, its earlier weeks no longer describe its plan. Watch leaves [that account](#an-account-that-was-not-read) out until the declaration has been reviewed. After that it withholds estimates until the history it uses holds only complete weeks on the new plan.

A Claude limit nobody has used has no reset time. It counts as read, with its whole allowance and no clock, also at the first reading of a week. When the first reset appears, Watch counts only the change in balance and keeps outstanding reservations. A missing date cannot trigger a refill. If some of the limit is used and the date is missing, the use counts and waits for its date. The latest reading may lack one: the plan takes no balance from it, and refusing it would show the minute somebody starts. If a week closes before the date appears, that account counts as [not read](#an-account-that-was-not-read) in the plan. Watch withholds a projection when the readings cannot establish which cycle a debit belongs to.

The plan uses the accounts at other times than people did, so it takes only the opening reading from their sessions. From then on a five-hour limit in the plan starts with the plan’s own first use and refills five hours later, as at Claude. An estimated use costs units and starts nothing. A weekly limit ends at a [fixed time of the account](https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work), used or not. A new account starts without a session, and its week ends when that of the account named in the prices does. The first reading with a date tells that time, for the weeks before it too. A week for single models that never shows a date ends with the account’s common week. If that has none either, a week lasts seven days from the first use in the plan. So it hardly matters for the count whether the named account was in use. Right after you add an account that nobody has used yet, wait a week before you buy by the forecast: until its week end is known, a count for a larger team can be one account too low.

A provider can date a Claude or Codex limit up to 60 seconds late, because its clock runs ahead or it rounds to the minute. Such a reading counts, as in routing, and the limit may refill that much before its date. A Claude session dated further ahead than it can last is as old as the reading that first showed it. Stored readings never change.

#### How Codex periods begin

A Codex limit nobody has used is dated one whole period ahead of every answer, so its date moves until the first use. That is known from public reports ([five hours](https://github.com/TauCetiProject/TauCetiWorker/issues/1411), [a week](https://github.com/openai/codex/issues/15110)), and OpenAI has not confirmed it. So Watch goes by its own readings. A date that moves along with the answers before it was reached counts as none. If a limit of that length was seen waiting like this after a period had ended, its periods start with use. An account that is new, comes back or was reset by hand proves nothing, since it waits either way. Five hours and a week are decided separately. Otherwise the work has to fit both ways, with periods that start with use and with periods that follow each other at fixed times. Dates of one period up to a minute apart count as the latest of them, for the plan only. A period has begun once its date stays while the answers go on, so a limit that still shows all of its allowance keeps its date too.

Claude and Codex report percentages of different ceilings, so 10 points of five hours and 10 points of a week are not the same amount. Watch counts each limit by itself. A request has to fit into every limit of an account, and the dial shows the tightest one.

Codex answers in whole percents, as [the type in OpenAI's own code](https://github.com/openai/codex/blob/main/codex-rs/codex-backend-openapi-models/src/models/rate_limit_window_snapshot.rs) shows, so each limit can hide almost one more. For a much larger team that adds up to whole accounts. So the plan counts one more percent at the last answer of each period in which a limit was used. Whether Codex rounds down or to the nearest isn't known, and the plan holds for both.

#### Large requests within five hours

Two requests of 40.3% don't fit side by side into the 80% that the reserve leaves of one five-hour limit, though the readings show 40% each. Which requests meet on an account also depends on their order. So where Codex has a five-hour limit, an exact number of accounts can be too low, and the smallest difference tips it. In 720 made-up pools, at one to three times today's team, an exact number was too low in 38: by one account in 30 of them, by up to seven in the largest. In one pool it would have refused a request with nothing kept in reserve.

A Codex pool in which any account has a five-hour limit therefore shows:

- **Forecast: "at least N".** N is what the heaviest week alone needs, with the reserve, taken from the readings without growth. What rounding or a booking that nobody confirmed can add is left out, and what an account lost while nobody read it. One case is left: if the last two answers of a period both hold bookings above the real use, they confirm each other, and what is more than one percent of that counts. Large requests can need more. There is no number of accounts to add and no cost. So the pool has no total either, and [`annualLimit`](#configuration) never warns, also with Claude in it: set a reminder for the budget outside the pool. With fewer than three people enrolled now, or at any time in those weeks, the row gives the reason without a number.
- **Dial: "about".** It places the use of the last weeks on the accounts you have, both limits at once. **It is what to watch.** It says when accounts are missing, never how many. It is about right and errs on the careful side: in 95 of 100 made-up pools no more than 2 points were missing from what it says, and one in ten had 13 points more, or better.
- **Reserve alarm.** It fires when the last two weeks missed the reserve in either limit, when steady growth no longer fits, or when the week alone needs more accounts than you have. It also fires once the dial has been below the reserve for 15 minutes in a row, and then ends only when the dial is three points above it, or when no reading of the last 36 days shows any more how the periods begin. That needs readings that show [how the periods begin](#how-codex-periods-begin). The alarm names no number. It can fire while the forecast says "at least 5" and you have 8: the forecast counts only the week, the alarm counts the five hours too. In 647 made-up pools it warned in 100 of the 141 that ran short, and in 7 of the 506 that had enough. In the 220 of them that were followed through a week, no warning ended and came back. **What it misses:** 41 pools, almost all of them pools whose readings don't show how the periods begin. There a dial below the reserve is the sign to look at, also without an alarm.

If the reset times of a pool don't fit together, nothing can be placed. The forecast says so and the dial is unavailable. The alarm then still counts what the weekly balances lost, and fires if the week alone needs more accounts than you have.

A Codex pool in which every plan has only a weekly limit keeps its exact number: nothing has to fit side by side there. In 73 such made-up pools it was never too low, and the whole reserve was left. Claude keeps its exact number for today's team, also in one pool with Codex.

While no account of a Codex pool ever rested, the readings don't show how its periods begin, and the dial can be clearly too low because the work has to fit both ways. The first period that runs out and waits for its next use settles it. A Codex pool with shared limits or in another unit is planned like any other provider.

A stored balance is the provider’s answer less what the requests that ended after it booked. The next answer covers those requests, and what they booked too much comes back. So for planning Watch gives each subscription limit at least what a later reading of the same period leaves. The last booking of a period stays, because nothing confirms it, so the plan can count a little too much use. A limit that rises by more than 10% of its allowance above every balance of its last five readings keeps that rise, and Watch withholds the projection as for any balance that contradicts itself. The first five readings of a history or a period cannot show this. **A refill before its date that keeps the date looks like a booking if it is smaller than that, or if it follows the use within five readings. The plan then counts that use too little.**

Watch counts the all-model weekly debit and allowance once per account. It compares each counter’s own peak with its allowance and holds the reserve separately in every counter. One account-minute supplies one replay load, with the measured change in each balance. For example, a 2-point weekly change and a 10-point session change cost 2 and 10 in their respective counters. They measure fractions of different ceilings.

Models can share that load when their eligible accounts, counters and selection order match. Both family counters can move in the same minute. Watch withholds an estimate if routing depends on which model spent the quota or transferring work would require a conversion between different plans. It also withholds on unknown limits, conflicting identities, a changed inventory or an uncertain reset. Only verified captures with named counters support this calculation.

At a known reset or the end of the last closed week, Watch estimates the time since the last answer, less than four minutes, from each counter’s own observed average rate. It rounds up to a whole basis point and caps the estimate at the remaining balance. Watch processes independent refills in time order, charging the estimate just before refill and keeping the new cycle’s observed opening debit. A continuing counter keeps its actual reset time. Its estimate stops at the end of the week so the next week’s readings cannot change the forecast. A longer interval or missing exposure prevents sizing. **The estimate assumes the unobserved minute looked like the observed ones and cannot see a burst that happened only there.**

In one synthetic week the all-model allowance used 6,040 basis points, including a burst just before its reset. Watch estimated 5,040. The continuing session counter recorded its entire 320-point increase. Its own later reset put the estimated session total two points above the true 2,720. In the reverse case Watch estimated 2,400 of 3,400 session points while recording all 270 weekly points. Watch applies no burst threshold across counters because there is no validated cutoff for distinguishing a burst from normal variation.

An unavailable gauge can carry an optional fixed `reason`. The forecast reports the same explanation for a withheld plan. Reasons travel only in read responses. An older Gateway can reject the entire gauge or forecast reply when a newer Watch supplies an unfamiliar reason or field.

#### Claude's number for a larger team

**For more people the page says "about", and to count at least one account more.** Look again when half of them are there. In 496 made-up Claude pools of 3 to 40 accounts, the number was held against what the pool's own order of using accounts needs:

| Team                          | Numbers | Right | Too low | Too high |
| ----------------------------- | ------: | ----: | ------: | -------: |
| Today's                       |     496 |   466 |       8 |       22 |
| Twice or three times as large |     879 |   665 |     100 |      114 |

For today's team it was never too low by more than one, and too high by two to four in 4 pools. In most of these pools the accounts they already have are enough, which is easy to get right. Where more were needed or named, today's number was right in 80 of 110 and the larger one in 461 of 675.

**The estimate for larger teams missed the bar set for it.** One account more was to be enough in at least 95 of 100 pools. It wasn't in 25 of 464, and the worst was sixteen short, for three times the team. In 520 other pools of the same kind it wasn't in 37 of 463, so expect about one in fifteen. Large requests are the reason: 12% of the pools that have them miss it, 1% of the others. Nobody has measured how large real requests are. In those 25 pools no request was refused at the full limits. What isn't kept there is the reserve, for single requests.

**The gauge** was right to two points in 444 of 494 pools. With three or four accounts be more careful with it: once it showed 14% free although a request found no account.

In half of these pools the figures came from Claude's answers and twice an hour from its usage page, in the other half from the page every minute. Accounts waited after refusals, and all had one plan size. Another 24 pools drawn the same way got no number. With two plan sizes the numbers can be far worse. `watch::forecast` gives the count itself, without "about".

#### Several requests in one reading

Claude's use can show only with a later answer. If an account serves two large requests and then rests, one reading shows both. When that is more five-hour use than the reserve leaves on an account, over 80% with a reserve of 20%, Watch can't place it. One request of that size fits on no account that has the limit, however many there are. Two of half the size do. The readings hold no request's size, and how many ran at once says little: in made-up pools at least two requests were seen in 86 falls of 40% or more, and in 72 of those a single one made almost all of it. So Watch doesn't guess.

- **Forecast:** no count, no cost and the reason: **One reading shows more five-hour use than the reserve leaves on an account, and can't tell one large request from several**. Beside it stands what the week alone needs, as a [minimum](#weekly-minimum) without growth. That holds either way. `watch::forecast` answers with one account while the accounts you have cover the week. The page shows no number then, because it would read as if one were enough. It says that they cover what the week needs, and that this says nothing about the five hours. Only a least above the accounts you pay for is shown, as **≥**.
- **Dial:** none, with the same reason.
- **Warnings: none to buy accounts.** Watch sends no reserve warning for such a pool, even if the last two weeks missed the reserve or the week alone needs more accounts than there are. There is no cost either, so `annualLimit` never warns. An open warning of either kind stays open. If minutes of those weeks are missing too, the plan is one [after a stop](#after-a-stop), with its reason and its warnings. The warnings that an account or the pool runs low now go on, as do those about readings and failed requests.
- **What to look at instead:** the minimum, if the page shows one, and what is left on each account. If the five hours of most accounts often run low at the same time, more accounts help.
- **How long:** as long as the week of the reading is one of the last four complete ones. So the count and the dial are back four to five weeks after the last such reading. With large requests the next one can come before that.

A reader gets the reason only with `severalRequests: true`, in `watch::forecast` and `watch::gauges`, and the minimum only if it also sends `minimumAccounts: true`. Any other gets what it got before: no count, the general reason, and a dial without one. The general reason stays for everybody if the reading shows too much for a week's limit as well.

## PostgreSQL check

Run `node workers/watch/tests/postgres-write-recovery.ts` on a separate empty disposable instance with the same inputs to check restart behavior after a rollback or a lost commit reply. Each attempt uses a fresh connection. The drill injects the failure before or after a real commit and checks the surviving rows, including the outbox lease and receipt. It never calls the receiver.

Run `node workers/watch/tests/postgres.ts` from the repository root with `WATCH_TEST_PORT` and `WATCH_TEST_PASSWORD` and the private alias inputs above set for an empty disposable PostgreSQL instance on a random loopback port. The check uses the postgres database and role, creates test tables, exercises concurrent claims, lease loss, private reads and crash recovery, and leaves teardown to the test environment.

For the weekly reminder drill, set `WATCH_TEST_SOCKET` to the absolute Unix socket directory of a separate empty disposable cluster with local access for the postgres role. Run `node workers/watch/tests/postgres-weekly-actions.ts`. It uses synthetic accounts and a local receiver, copies the stopped writer's database to `restored`, and checks takeover, retries, privacy and which actions still apply at delivery. Dispose of the cluster afterwards.

`node workers/watch/tests/postgres-forecast.ts`, with the same variables and its own empty instance, checks `watch::forecast`. It seeds 36 days of synthetic minute readings for three providers and calls the function as the gateway would, through a role holding only the six grants above. It compares the answer with `readProject` for the same input, the learning state included, and shows each grant is needed. Before each timed read it appends missing minutes and closed quarters. It measures the page's request to add eight people, checks that every provider is `ready` at the latest capture and reports both elapsed time and event loop delay.

## Offline stream replay

The internal `makeCoincidentReplay` stress test starts each sample with the observed stream count on each account. Every projected load, even a fractional copy, holds another stream until the next sample. Models on one account share that count. A new account has its own streams. The next sample replaces stream counts while quota debits carry forward until reset. The ordinary planner continues to use observed occupancy alone.

One balance change for an account and model represents one load. A minute cannot establish actual arrival times or durations. `observedReplay` checks the scenario at recorded enrollment and declines a load that explicitly covers multiple requests. Token or currency amounts alone cannot establish request counts. A stress result alone cannot justify a purchase.

The internal `buildPlan` helper takes synthetic readings, enrollment intervals, sealed operational buckets, a price and reserve policy, and proposed team sizes. Matching independent accounts contribute to the same peak when model scope, limit and reset cycle agree. Shared counters contribute once. The current week's inventory can supply equivalent accounts, but its usage does not train the replay. When the replay uses a template, each historical sample must match its current models, stream limits and quota windows. A mismatch withholds account estimates, shortfalls and reserve warnings. Conflicting samples, incomplete coverage and incompatible replacements also withhold estimates. This scenario has no worker function, report or notification path.

Run this example from the repository root with dependencies installed. Change `[4]` to try other team additions or supply your own synthetic `Evidence` in place of `training`. The first stage uses current enrollment. Each following stage adds one team.

```sh
pnpm exec node --input-type=module <<'JS'
import { buildPlan } from "./workers/watch/src/planning.ts";
import { training } from "./workers/watch/tests/planning-data.ts";

const { projection } = buildPlan(training, [4]);
for (const stage of projection.stages) {
  for (const plan of stage.providers) {
    console.log(stage.headcount, plan.provider, plan.quality, plan.required, stage.monthEndUsd);
  }
}
JS
```

The columns show headcount, provider, data quality, required accounts and the normalized monthly run rate across providers in USD. See [Calendar spend](#calendar-spend) for a forecast using actual dates. Run `pnpm --filter watch test tests/planning-growth.test.ts` for the regression checks.

### Compare a forecast with the following week

Use the offline example below to check the peak shortfall predicted at current enrollment. Supply two to four complete local weeks and the policy known before the next week starts. The forecast excludes readings and membership changes at the cutoff. Its comparison uses only the next complete local week, with that earlier reserve and calendar. It returns aggregate exposure and shortfalls in the original quota unit. Simulated teams stay separate.

A quota can outlast the local week. Within completed weeks, Watch compares a refilled quota with a continuing quota covering the same work. The continuing debit less the usage on the fresh balance counts against the previous allowance. Watch replays this portion before refill, including when the roster changes at a week boundary. Sealed quarters establish coverage. They count terminal requests by admission time, so retries can consume quota without adding a request. If several accounts refill together and only a shared balance shows their earlier spend, Watch retains the measured total but withholds sizing, cost and reserve conclusions. An independent balance can identify an account’s debit. When one account refills, an unchanged sibling can also rule out spend on that sibling. Watch withholds sizing when the counters disagree or the side of the refill matters and remains uncertain. The comparison checks each opening balance against the last reading before the cutoff. It deducts the earlier reserve from the original limit once per bucket, caps spendable credit at the remaining allowance above that reserve and replaces it at the actual refill. If Sunday exhausted the usable balance, one more unit on Monday before refill counts as a one-unit shortfall. An existing deficit alone counts as zero. Only new work contributes to the week's burn. The comparison uses actual usage without scaling for enrollment. The projection scales the portions on either side of the week boundary by their respective opening headcounts.

For the same model, independent fixed quotas need matching durations but may have different amounts or reset times. Calendar quotas need matching limits and local reset schedules. Two independent caps in the same unit with the same duration on one account for one model cannot establish separate capacity. Where these comparisons fail, Watch reports Learning for that provider and withholds combined cost and unsupported reserve and budget conclusions. Other providers and independent incident evidence remain available. The offline comparison still requires equivalent independent plans.

```sh
pnpm exec node --input-type=module <<'JS'
import { predictWeek } from "./workers/watch/src/calibration.ts";
import { past, actual, snapshot } from "./workers/watch/tests/calibration-data.ts";

const trial = predictWeek(past, "alpha", past.now, snapshot);
console.log(trial?.compare(actual));
JS
```

The synthetic example predicts a five-token peak shortfall and observes fifteen. Each phase needs an observation at every minute boundary, complete enrollment and sealed quarter-hour totals. Matching accounts must have equivalent independent quotas in one unit. A missing observation, conflicting inventory, ambiguous reset or unattributable opening debit can leave the forecast or comparison undefined. Shared quotas and metered spend are outside this comparison.

Set `capturedAt` to the Unix millisecond timestamp when the entire policy was recorded, strictly before the cutoff. The selected catalog price must be dated no later than that snapshot. For the forecast, use only the policy, readings, enrollment history and sealed totals available before the cutoff. Use the following week’s observations only for comparison. The caller must verify when each record was available. This in-memory calculation checks event times but cannot detect late arrivals, backfills or later corrections. It adds nothing to worker reports.

## Compare two observed weeks offline

Run this example from the repository root with dependencies installed.

```sh
pnpm exec node --input-type=module <<'JS'
import { compareWeeklyBurn } from "./workers/watch/src/week-change.ts";
import { normal, basis } from "./workers/watch/tests/week-change-data.ts";

console.log(compareWeeklyBurn(normal, basis));
JS
```

Quota burn rises from 40 to 45 while exposure rises from four to six enrolled person-weeks. At the first week's rate of 10 units per person-week, enrollment accounts for +20. The rate falls to 7.5 at the new exposure, contributing −15. This order assigns the interaction to usage. The two effects sum to +5 before rounding. They describe measured movement without establishing its cause. Growth percentages use unrounded totals and rates. A zero baseline gives `New` when usage starts and `—` when both values are zero.

Supply synthetic `Evidence` and a separately verified basis for one provider over two consecutive completed local weeks. The policy supplies the zone and first weekday. Each day contributes one day of exposure, including idle members. Partial days use their actual elapsed fraction. The basis gives the opening and closing instants, the common unit and every expected account, weekly bucket and limit. Verify stable allowance terms, complete inventory, roster, observations across refills and sealed quarters independently. Samples alone cannot establish those facts or recover consumption hidden between samples.

The comparison accepts equivalent independent accounts with one route and one fixed seven-day quota each. Shorter windows do not add to burn. It requires aligned minute observations through the closing boundary and an earlier observation for a debit at the first refill. A boundary debit needs a verified reset and belongs to the new week. Missing evidence, ambiguous changes or totals that fail to reconcile return `undefined`. A measured zero remains zero. Prices, invoices, metered spend, shared balances and forecasts are outside this calculation. It has no worker function or delivery path.

## Calendar spend

The capacity stages report run rates. `annualUsd` counts twelve months of required subscriptions, provider fees and other recurring commitments, plus 52 weeks of projected metered spend. Despite its name, `monthEndUsd` is that annual rate divided by twelve. Neither uses accrued charges or renewal dates. `incrementalMonthlyUsd` is the added monthly rate relative to the previous stage, starting with additional subscriptions needed at current enrollment.

From the repository root with Node 26.15.0 and dependencies installed, project one pool’s **calendar month or calendar year** offline. The command starts no worker, calls no service and cannot change the annual budget alert.

```sh
pnpm -C workers/watch run calendar-spend --help
pnpm -C workers/watch run calendar-spend < workers/watch/tests/calendar-spend.example.json
```

The [example](tests/calendar-spend.example.json) covers February 2027 in UTC. The first fourteen dates cost USD 165. The remaining fourteen add USD 140 in projected usage and a USD 15 commitment.

```json
{ "period": "month", "currency": "USD", "amount": "320" }
```

For scripts, run `node workers/watch/src/check-calendar-spend.ts < input.json` directly. Exit 0 prints one JSON line. The exact USD amount is a string containing an integer or a reduced fraction such as `"1/7000000"`. Exit 1 withholds the estimate. Exit 2 indicates incorrect arguments or an I/O error. Errors omit input values. Treat any failure as unknown.

### Prepare the input

Supply a single UTF-8 JSON object of at most 2 MiB. Use the example’s field names and JSON.stringify spelling for strings and numbers. Indentation and line breaks are fine. Duplicate keys, extra fields and numbers that change on a JSON round trip withhold the estimate. Use only aggregates. Leave out names, account identifiers and invoice details.

- Set `schema` to `"watch-calendar-spend-v1"`, `scope` to `"pool"`, `currency` to `"USD"` and `period` to `"month"` or `"year"`. No conversion is performed.
- Use local `YYYY-MM-DD` dates in `zone`. The period contains `asOf`. Each interval starts at the beginning of `from` and ends just before `to`. The cutoff date belongs to the remaining interval.
- In `monthToDate`, cover month start up to `asOf`. Aggregate incurred subscriptions, fees and other fixed costs as `fixedUsd`. Include actual project spend in whole USD micros as `meteredMicros`. Count each shared project once.
- In `monthRemaining`, cover `asOf` up to the next month. Group fixed charges into one `{ "at": "YYYY-MM-DD", "usd": 15 }` commitment per due date. Use `[]` only for a verified absence of charges. Each remaining local day uses one seventh of `meteredMicrosPerWeek`, even across a clock change.
- For `"year"` only, add `beforeMonth` from January 1 to month start in the accrued format and `afterMonth` from next month to next January 1 in the remaining format. The command never substitutes a month for a missing year.
- All amounts must be nonnegative and at most `Number.MAX_SAFE_INTEGER`. Mark each interval `complete: true` only when it covers every charge across the pool. Include explicit zeroes for empty intervals. A missing price, unknown usage or incomplete interval must stay unknown. Never substitute zero or add a capacity stage total.

The command resolves local dates and calls [projectCalendarSpend](src/calendar-spend.ts). The TypeScript helper accepts epoch milliseconds and returns exact Effect rationals for both periods. Neither interface can independently establish completeness.
