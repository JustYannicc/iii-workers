# ledger

Measure pooled model usage without collecting conversation content or caller identifiers. The pool writer (Pools in the managed layout) records attempts and closes complete intervals in PostgreSQL. The worker removes expired data and refreshes a public price catalog. The internal weekly tool report contains only figures approved for the whole pool. A Gateway configured for team traffic can read a limited usage comparison. Detailed reports stay inside the authorized service.

## Install

```sh
iii call compose::add worker=ledger
```

Maintenance needs the stock cron worker, an isolated PostgreSQL database per pool and an active writer lease. At startup Ledger waits up to two minutes for its tables and a valid lease belonging to this task. It checks once a second without writing. Once bound, it never adopts a replacement generation. Provision the tables once with `initialize` from `ledger/ingest` using a schema owner. Once the tables and index exist, startup skips DDL. Grant the managed writer insert and select on attempts and intervals and select on rates. Weekly tool grants are listed below. Grant the maintenance role select and delete on ledger tables, insert on rates and the permissions required to check the lease. Keep these roles and the database off public query surfaces. Use verified TLS for remote connections.

## Quickstart

```sh
iii call ledger::status
# { "state": "disabled" }
```

To test PostgreSQL behavior, set `LEDGER_TEST_PORT` and `LEDGER_TEST_PASSWORD` for an empty disposable local PostgreSQL database and run `pnpm exec node live/postgres.ts` from the worker folder. It uses the postgres role and database, refuses port 5432 and leaves its tables for inspection.

## Configuration

No settings in the console. The operator supplies startup policy and private file paths to the processes that enforce them.

| Variable | Where | Effect |
| --- | --- | --- |
| `LEDGER_MAINTENANCE` | Worker | Set to `enabled` to run the retention and pricing job on startup and every quarter hour. |
| `LEDGER_PRICING` | Worker | Set to `offline` to run retention without downloading prices, even with an empty catalog. Existing prices still apply and missing estimates remain unknown. Defaults to `online` when maintenance is enabled. |
| `POOL_DATABASE_URL_FILE` | Worker | Owner-only file containing a PostgreSQL URL. Remote hosts require `sslmode=verify-full`. Other URL options are refused. |
| `LEDGER_TOOLS_DATABASE_URL_FILE` | Worker | Owner-only PostgreSQL URL file for the weekly report reader, with the same transport checks as `POOL_DATABASE_URL_FILE`. Requires `POOL_NAME`. A missing file disables the read. |
| `POOL_NAME`, `POOL_OWNER_FILE` | Worker | Lease scope and protected file containing this task's unique owner ID. |
| `LEDGER_INTERVAL_DAYS` | Worker | Retain interval summaries for 30 to 366 elapsed days. The default of 181 covers two 90-day periods in UTC. A longer local day can leave the previous period incomplete. |
| `LEDGER_RATE_PROVIDERS` | Worker | Optional JSON array of provider mappings such as `[{"provider":"hosted","catalog":"example"}]`. A mapping only copies exact model IDs into the next snapshot. It cannot replace an existing catalog provider. |
| `LEDGER_ZONE` | Ledger and team writer | IANA business calendar, default UTC. Keep the calendar fixed for the dataset. |
| `LEDGER_ISSUER_KEY_FILE` | Worker | Owner-only file holding the capture issuer's Ed25519 public key as hex DER (SPKI). A file with any group or other permission is refused, as the database URL file is. With the three below and the database variables, it enables `ledger::evidence::put`. |
| `LEDGER_COVERAGE_FIRST_BUCKET` | Worker | The first UTC quarter (Unix milliseconds, digits only) a capture must say it covers, the same value the hourly read is given. |
| `LEDGER_EVIDENCE_MAX_AGE_MS` | Worker | How old a capture's fence may be when it arrives, 1 ms to 7 days in digits only, the same maximum age the hourly read is given. Also the intake's retention. |
| `LEDGER_BREAKDOWN` | Report service | Only `enabled` permits a team breakdown in the dashboard report. Default pooled only. |

Raw attempts and their delivery receipts expire together after 30 days. Retention runs on the next successful sweep. Monitor downtime and set independent backup expiry. Replays older than the raw retention window are refused. Recording and closing a quarter share a transaction lock against cleanup and check expiry against PostgreSQL’s clock after waiting, as cleanup does. Keep the database clock accurate.

For a team writer with restart tracking, run managed database initialization before starting workers on a new database. Only the provisioner creates the four private tables. An older database without them keeps its original retention and missing restart days. This version has no migration command. Restore lost history before repeating setup. Restore `gateway_usage_progress`, `gateway_usage_admissions`, `gateway_usage_ranges` and `ledger_usage_losses` together with the claim, outbox, attempts and seals. Give the maintenance role schema USAGE and SELECT and DELETE on the admissions, ranges and losses tables. A missing grant rolls back the sweep. Admissions expire with attempts. Finalized loss rows expire with intervals and a range stays until its last quarter expires. If a pending range outlives its first receipt deadline, cleanup removes its loss rows and keeps the range to prevent late writes. Expiry cannot turn a pending gap into a completed one.

A signed capture of the pool holds PostgreSQL's advisory lock `(173045, -1)` exclusively on its own connection with `pg_advisory_lock` before it begins its repeatable-read, read-only snapshot, and releases it with `pg_advisory_unlock` after it commits. Recording a turn or tool week, closing a quarter and saving a price version take the shared side inside their transactions, and cleanup takes it exclusively, so none of them commits between the lock and the snapshot. A lock taken inside the capture's own transaction would not do: the snapshot is fixed at its first statement, before the lock is granted. `pnpm exec node live/capture-barrier.ts`, with `LEDGER_TEST_PORT` and `LEDGER_TEST_PASSWORD` for a fresh disposable database, shows a price write waiting for a capture, record, seal, a price write and cleanup finishing behind a capture, a capture waiting for record, seal and a price write held together and for cleanup, and all of them at once, with no deadlock. The pool writer fences its own outbox writes separately without taking this key.

## Functions

- `ledger::status` returns the maintenance state. Waiting means no run has finished. Ready and unavailable describe the last completed run, and after a failure new runs follow within seconds. Ready does not check the database again between two quarter hours. While a run is still opening its connection or sweeping, the previous state remains visible.
- `ledger::tools::report` reads the last four closed UTC weeks for the gateway. See [Weekly tool counts](#weekly-tool-counts).
- `ledger::evidence::put` stores one signed hourly capture of the pool, internal, for the pools worker's issuer. See [Signed captures](#signed-captures).
- `ledger::maintain` runs only on the scheduled tick when enabled. A scheduled run can retry opening its database connection twice, with 250 ms between attempts. Each attempt allows five seconds and the whole connection step allows 16 seconds. Startup keeps its single connection attempt. If the run fails, status says unavailable at once and stays so until a run succeeds. An overlapping tick is skipped, also while the new tries below are under way, so there is never a second sweep.

  A failure that can pass is tried again in the background, after 1, 2, 2, 3, 3, 3, 10, 20, 40, 80 and 160 seconds and then every five minutes: a refused or lost connection, a server that is starting or stopping, a timeout, a lock or a deadlock, and any database error not named next. Each try is a whole new run with its own session and lease check, and downloads prices only if they are still due. A lost lease, a refused login, a missing grant, table or column, a violated constraint, an invalid setting and a failed price download wait for the next quarter hour.

  A stop cuts off a run, a report and a capture at once, also while the database does not answer, and their callers get an error. PostgreSQL rolls back what was not committed, and the next start sweeps again. A capture sent again with the same id and bytes is stored once.

  A failed refresh leaves the previous catalog in place. Agent Guard denies this function by default. If you maintain a custom deny list, include `ledger::maintain`.

- `ledger::usage::report` is an internal read for the gateway. It compares the last 1, 7, 30 or 90 complete local days with the preceding period of the same length.

## Weekly tool counts

`ledger::tools::report {}` returns `clients` (the supported counting methods) and four Monday–Sunday `weeks`, oldest first. The window moves at Tuesday 00:00 UTC after a day for late uploads, by the database clock. A caller cannot select dates, a team or a client. A missing week and a withheld week look identical. Both have the Monday date, null `count`, `recognized` and `failures`, and empty `actions`. Null never means zero. The same applies to an unreadable release. A failed read returns `ToolsUnavailable`.

Only the collector checks distinct callers. An action needs at least three people in one directory snapshot. Only qualifying parts count. The weekly count sums the rows shown, including a qualifying `unknown/unknown` row. `recognized` sums the named rows. These figures undercount use when actions are withheld. A row of three calls tells a reader that three people made one call each. Treat the result as readable by every worker, since the gateway name check only routes the request.

A failure count needs at least three people reporting failures and three reporting successes within the same action and snapshot. No failures and withheld failures both appear as null. The weekly failure count sums the displayed failure counts or stays null if there are none. A missing signal contributes to neither outcome. Use these partial counts only for aggregate trends.

The [managed database setup](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/database.md) provisions this table and its grants without a Gateway login. For a separate installation with an existing Gateway role, provision the table with `initialize` as schema owner before upgrading restricted writers or maintenance. Run [tool-week-grants.sql](tool-week-grants.sql) with psql variables `writer` (managed writer), `reader` (report), `maintenance` and `gateway` (ordinary Gateway) set to distinct non-owner roles without inherited privileges. The writer can select and insert, the reader can only select, and maintenance can select and delete. PUBLIC and the ordinary Gateway get nothing. The reader opens read-only connections and never falls back to the maintenance URL.

`recordToolWeek({ week, payload })` in `ledger/ingest` takes the Monday date and the exact compact JSON of the released `ToolWeek`. The pool's `ledger_tool_weeks` table stores only those two text fields and `recorded_at` in database milliseconds. No upload, caller, salt or counting sketch belongs here. Identical bytes return `duplicate: true`. Different valid bytes for a stored week give a permanent `conflict`. Keep the original and stop retrying the conflict. In the packaged release, check the private writer snapshot for `tool_week_conflict` after the writer discards a conflicting release. A stored week alone cannot show whether the writer discarded a conflicting release. The interval sweep removes a week only after 181 days from the following Monday at 00:00 UTC, regardless of `LEDGER_INTERVAL_DAYS`. Expired releases cannot be inserted again. Run `pnpm exec node live/tool-weeks.ts` against a fresh disposable cluster with the test variables above to check privileges, replays and expiry.

For restore, select `coverage.toolWeeks: true` at capture and verification with [the tool-week projection](https://github.com/JustYannicc/iii-workers/blob/main/packages/pool-restore/examples/telemetry-with-tools.sql). Keep this five-table signed restore cutoff separately. The hourly `ledger::evidence::put` intake accepts a message built with tool weeks selected. Pass `toolWeeks: true` to `telemetryMessage` in its configuration. The builder includes `telemetry.toolWeeks` in the signed payload and keeps only `firstBucket` and `intervalDays` in its `coverage` field. Adding a flag directly to the signed `coverage` field makes the capture invalid. Hold startup on a mismatch. Even a signed week missing after expiry needs operator review (`expired_missing`). If the calendar is older, preserve Ledger's first release. If Ledger is older, leave lost weeks unavailable. When both stores roll back, the calendar alone cannot prove what was published. Keep the database clock accurate and never backfill a week from partial counts.

## Signed captures

`ledger::evidence::put` takes `{ message, signature }`: the exact UTF-8 text of a `telemetryMessage` from `pool-restore/telemetry`, at most 32 MiB, and the issuer's Ed25519 signature of it in 128 lowercase hex digits. Before anything reaches the database it checks, against this process's own configuration and never against the database or the caller: the signature with the issuer key; the `telemetry` domain; the scope of the configured `POOL_NAME`; the signed coverage equal to `LEDGER_COVERAGE_FIRST_BUCKET` and `LEDGER_INTERVAL_DAYS`; a capture time no later than now; a fence within `LEDGER_EVIDENCE_MAX_AGE_MS`; and the canonical form pool-restore signs. Any failure is `EvidenceRefused` with reason `invalid`, the same for every check.

A capture is stored once per cutoff id. The same bytes again answer `{ duplicate: true }`, so an issuer that lost an answer retries with the same id and bytes. Other bytes under a stored id are refused as `conflict` and never replace it. Each new capture removes stored captures fenced more than the maximum age plus an hour ago, since no read can use them. `unavailable` means the intake is not configured, another capture is being stored at that moment (one store runs at a time, so replays cannot each take a database connection), or the database did not answer; the capture may or may not be stored, and the same bytes again settle it.

Any worker on the engine can call any function, and a caller's name is not authenticated, so the caller check (`pools` only) routes and does not protect. The signature does: without the issuer's key a caller cannot store, replace or remove a capture, and since nothing reads the database before the signature checks out, every refusal answers the same whether an id is stored or not. A flood of unsigned calls costs one bounded signature check each and writes nothing. A replayed genuine capture past the maximum age is refused, and each stored capture removes the expired ones, so after every store the table holds only captures from the last maximum age plus an hour; if captures stop arriving, the last of them stay until the next one. Availability is not protected: a worker on the engine that floods the function can still slow the issuer's calls. Refusals carry fixed text, the wide event records only `duplicate` or the refusal's reason, and the store runs untraced, so neither the bytes nor the id appear in an answer, an event or a span.

Nothing here decides which capture is the latest. The hourly read takes its cutoff id from a separately protected record and looks up the stored capture with that id. A stored row's own id is never the latest.

A database this worker does not provision itself needs the table, readable and writable (SELECT, INSERT, DELETE) by the worker's role:

```sql
CREATE TABLE ledger_evidence (
  cutoff_id text PRIMARY KEY CHECK (cutoff_id ~ '^[0-9a-f]{64}$'),
  captured bigint NOT NULL, fenced bigint NOT NULL, digest text NOT NULL,
  message text NOT NULL, signature text NOT NULL);
```

`pnpm exec node live/evidence-intake.ts`, with `LEDGER_TEST_PORT` and `LEDGER_TEST_PASSWORD` for a fresh disposable database, races identical and conflicting puts and checks one row each time.

## Dashboard usage

**This report requires seals written after the writer switched to certifying completed usage.** A `witnessVersion: 1` certificate requires at least three distinct people who each completed a final, non-denied request with known positive token usage in the certified group. Older seals count admissions and cannot certify usage for this report.

Set `LEDGER_ZONE` on Ledger itself and on the team writer (Pools in the managed layout). Use the same fixed IANA name for Watch’s `policy.zone`. The report sums certified quarters, so a different writer zone does not change the figures today. The internal all-quarters mode would depend on the writer and reader agreeing on day boundaries. Each comparison ends at local midnight. A clock change can give the periods different elapsed lengths (`unequalExposure`). Only `days` is a request parameter.

**Ledger releases a day 65 minutes after local midnight.** A request can run for 60 minutes, with another minute for settlement and four minutes for the writer to flush deliveries and seal the quarters. Until then Ledger treats the day as missing in every comparison, even if all quarters are already sealed. With synchronized clocks and a healthy writer, a single open request cannot decide when figures appear.

Keep the clocks on Ledger, the pool writer and PostgreSQL in sync. Ledger uses its own clock for release. If it runs ahead, the writer has less time to finish.

A writer fault can leave a day missing. For example, a lost delivery confirmation can leave a quarter unsealed. A slow clock check after admission can exclude a request from certification while still allowing the quarter to seal. If a fault or backlog delays sealing beyond the budget, the day can still be missing at release time. A later read can show it as complete once the writer catches up.

The report uses `POOL_DATABASE_URL_FILE` even with maintenance off. Each call reads one repeatable, read-only snapshot. A reporting role with SELECT on `ledger_intervals` alone can read fully sealed days. For restart coverage it also needs SELECT on `gateway_usage_progress`, `gateway_usage_admissions`, `gateway_usage_ranges`, `ledger_usage_losses` and `ledger_attempts`, plus SELECT on just `generation` in `gateway_usage_writer`. Use the private Ledger login. The attempts table contains sensitive data.

[Managed setup](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/database.md) gives Ledger these reads at initialization. If an earlier writer owns the claim and setup asks for `grant-restart-coverage`, run it as the writer with workers stopped, then repeat `init` as the database owner. The packaged supervisor leaves Gateway stopped, so startup alone produces no usage report event. When Gateway calls `ledger::usage::report`, check `ledger.restartCoverage` on the private wide event for read access. Ledger warns once per process when a report cannot read the writer claim. It says nothing about activity or the coverage of any particular day.

The gateway name check is routing hygiene. Worker names do not authenticate callers. Ledger applies all withholding before returning a result.

The pool and each released team show total `tokens` only. Tokens sum measured input plus output from attempts where both counters are known, including non-final attempts. Cache reads and writes are already included in input. An attempt missing either counter adds nothing and cannot change the published figures. The pool alone includes `tokensPerPersonPerDay`, the released token total divided by enrolled person-days. A zero denominator gives null.

Ledger skips the entire quarter for both pool and team figures if any cell lacks `measuredTokens`. This applies to all older cells, even when their summary counters are known. No historical values are reconstructed.

**The day total covers certified quarters only.** It undercounts by what one or two people used alone. In a small pool many days can show zero because at least three people must share a quarter-hour. The day certificate changes no published number in this mode. The internal `all` mode can use that certificate on the final seal to sum the whole day. No published function or setting selects it.

After release, a fully sealed day shows zero both when nobody used the pool and when people used it but never three in the same quarter. A day sealed entirely before Ledger stored measured tokens, or with only unstamped seals, also shows zero even if people used the pool. A denial alone cannot change the state. An unexplained gap or an invalid seal makes a day `missing`. Longer windows add only available days. If there is a missing day and no certified usage to report, the window is `missing`.

**A restart can cost a quarter’s usage without costing the day’s figure.** For this report alone, each quarter needs either a valid seal or a finalized loss. The writer records a loss separately when it reconciles the deliveries but cannot vouch for the quarter. Ledger skips that quarter entirely. A complete day can show zero even if every quarter was lost. Zero says nothing about inactivity.

The same rule applies on both sides of midnight and in the 7-, 30- and 90-day totals. For example, with 303 certified tokens per day, seven days still show 2,121 if the restart lost a different quarter. Losing the only certified quarter on one day drops the total to 1,818. All closing headcounts still count.

A pending loss at release keeps that day missing until the writer finishes reconciliation. Missing, stale, unreadable or conflicting evidence cannot fill a hole. Earlier restarts stay missing if tracking was off. The detailed, hourly and operational reads still require real seals.

When breakdowns are enabled, a team contributes only in quarters certified for that team. Ledger always holds back one certified team per day, chosen by name, even if every team qualified. Subtracting the visible teams from the pool therefore leaves at least one certified group. A team held back on any day stays hidden for the window.

Ledger sends the same full local days to `access::enrollment::daily`, at most 180 in one call. The pool's denominator sums the closing enrollment for every day in the period. No team headcount is available. An unverifiable history, database failure or refused caller gives `UsageUnavailable` with a fixed message.

A new pool can open any range immediately. Days that closed before the first verified enrollment observation have no data. Each period keeps its full dates and adds `enrollment: "unobserved"` when all closes predate tracking or `enrollment: "partial"` when only the first closes do. In either case the average is null. A wholly unobserved period is missing. A partial period follows the usual missing-day rule and can still show certified totals for observed days. The previous period follows the same rule independently. A fully observed period omits the field. No comparison treats an unobserved period as zero.

| Withheld | Reason |
| --- | --- |
| Logical requests (`requests`) | Four final requests and three tokens in a certified group reveal exactly one zero-token request. |
| Failures, blocked requests and throttles | One person can account for every event in a category. |
| Attempts and retries | A single person can account for all retries, and attempts can include zero-token activity. |
| Input, output and cache splits | A sparse category can be read directly or recovered by subtraction. |
| Estimated and actual charges, cache costs and savings | Public rates and token totals can isolate one model's usage. |
| Peaks, percentiles and speed | A single request can determine the result. |
| Provider and model breakdowns | These remain a known gap. Crossed with teams or pool totals, a small group can be isolated. |

### Limits of the dashboard report

Published totals are exact for the usage they cover. Everyone counted toward certification used at least one token. A total of 3 therefore means three people used 1 each. In the rare case where everyone else used the minimum, a member who knows their own usage can infer the others’ figures. For example, a member of a three-person pool who used 1,000 tokens and sees 1,002 knows the other two used 1 each. This disclosure is an accepted limit of v1.

The same inference applies when a pool total of 603 minus a visible team’s 600 leaves 3 for the withheld team. Identifying the three people requires knowing the withheld team’s three-person roster. A reader who knows a visible team’s three-person roster can likewise identify them when its total is 3, regardless of pool size.

## Recording usage

Use `ledger/contracts` in the pool writer before writing the outbox. Construct the turn from verified team membership, resolved provider and canonical model, measured numeric counters and fixed status values. Never pass through caller-supplied labels. Use `bucketTime` for the UTC quarter and `latencyBucket` for first token, wait and generation times in milliseconds. Unknown observations are null. Input includes cache reads and writes. Supply the actual metered USD charge only when known.

Run `record({ deliveryId, turn })` from `ledger/ingest` inside the writer's fenced read-committed transaction. A random UUID per attempt is separate from the report. Reuse it on redelivery. A changed body conflicts. Each retry that reached the provider has its own receipt and contributes to usage. Mark only the terminal attempt as final for request and error counts. Blocked demand includes only reported terminal denials and throttles. Record a known pre-dispatch rejection with zero usage and charge on a verified route.

A writer that tracks quarter boundaries in memory can use `const { record, seal } = ingestion(observe)` from `ledger/ingest`. Both operations pass the PostgreSQL time in Unix milliseconds to `observe` after acquiring the quarter and retention locks. Keep this synchronous callback short and advance the boundary only forward. The observation survives expiry or rollback and tells you nothing about whether a write committed.

After all deliveries for a quarter commit, call `seal` in a fenced transaction. Close observed idle intervals too. Leave gaps open after lost coverage. The writer attests at least three distinct verified contributors in memory for the pool and separately for each listed team. List certified combinations in `cells`. Set `segments` only if every populated team, provider and model combination independently meets the threshold. Never send contributor identities. Sealing freezes the summary and rejects later new attempts.

Each new sealed cell stores `measuredTokens`, the sum of input and output for attempts where both are known. Cache reads and writes are already in input and count only once. An attempt missing either counter adds zero, even if the other counter is known. The separate summary keeps unknown counters as null. A cell containing only unmeasured attempts still stores `measuredTokens: 0`.

Upgrade strict readers before the writer. Older cells lack this field and remain valid. Sealing never rewrites them, so their existing row digests stay valid. New digests cover the field along with the rest of the stored row.

## Reading detailed usage inside a trusted service

**Upgrading an existing deployment.** When the clock skips midnight, earlier versions could apply that day's later start to earlier dates. Ledger now resolves each day separately, which can change the quarters in rolling periods and fixed weeks. Before upgrading, withhold affected reports. Independently verify the original evidence for every corrected quarter, including idle quarters, and check overlapping prior releases for what subtraction could reveal. If either check is inconclusive, keep those reports off until an independent review establishes a safe boundary for the dataset. Ledger does not reconcile past releases automatically or authorize disclosure.

Only an authorized service should run `report` from `ledger/queries`. Supply 7, 30 or 90 days and the enrollment reader. Each comparison uses two complete local calendar periods and flags unequal exposure. The `performance` read compares two 24-hour windows ending at local midnight. It withholds both if either would split a local day across a clock change. Person-days integrate all enrolled members over the actual length of each day. Missing enrollment leaves the denominator unknown. Divide the pool total by person-days for a per-person daily average.

An absent interval makes the period missing. Every active day needs a certified quarter for the pool. Every active team needs its own evidence on each day it contributes before any team can be shown. Model totals also require evidence for every underlying combination. The service withholds a whole breakdown if its complement could reveal a small group. These controls reduce disclosure risk and cannot guarantee anonymity. The separate `operations` read is for internal capacity calculations only. Never publish its unsuppressed counters.

Percentiles use merged histograms of observed terminal requests. Throughput uses generated tokens and bucketed generation time and is approximate. Rates use the latest validated [models.dev](https://models.dev/api.json) snapshot available at the start of the quarter, identified by retrieval time and SHA-256. The download is a fixed GET with no usage data. The estimate applies USD per million text tokens to ordinary input, cache reads, cache writes and output at the applicable context tier. Missing usage or required rates leave the estimate unknown. Rates over 48 hours old are flagged. Compare the base API equivalent separately with metered charges and subscription invoices. Provider-specific speed, tools and credits are outside that estimate.

### Comparing cache costs

For each released total, `estimatedUsd` prices ordinary input, cache reads, cache writes and output at the applicable API rates. `allFreshUsd` prices the same total input once at the ordinary input rate, with output unchanged. `cacheSavingsUsd` is the signed difference between the two scenarios, all-fresh minus mixed. It can be negative when writes cost more than the reads saved. These are hypothetical API costs. Use `actualUsd` for reported metered charges and account for subscription invoices separately.

Sealing looks up each attempt's recorded catalog version, provider, model and context tier. A later catalog cannot reprice it. A stale version keeps the `stalePrices` flag. Missing usage, a missing required rate, a lost version or an older sealed summary without the comparison makes both new amounts unknown for that total. Treat a missing field in an older report like null. Both amounts follow the same suppression and breakdown rules as usage.

### Comparing weekly peaks

Only a seven-day `report` can include `weeklyPeakRequests`. Its `previous` and `current` values are the largest pooled counts of terminal requests in any one local clock hour in each of the last two complete Thursday through Wednesday weeks. These fixed weeks can differ from the rolling periods. No timestamps, groups or hourly series accompany the pair. An absent pair means unavailable.

The optional third argument, `PeakHistory` from `ledger/queries`, is a trusted server dependency. Existing callers can omit it. Never accept it from a request. Supply it only when an independent authority can establish all of the following.

- Bind the database to one configured `POOL_NAME`, active writer and fixed `LEDGER_ZONE` with a trusted clock. Call the report outside a transaction.
- Retain immutable commitments for every closed quarter, including idle quarters, independently of the database and its backups. Preserve the same commitments across restarts and overlapping weeks. Keep them private and respect retention. Never reconstruct them from a restored database.
- Independently establish continuity, contributor eligibility, successful terminal attempts with known positive usage per request and permission to disclose the pair alongside other reports. Aggregate counts alone cannot establish those facts. Withhold after any uncertain restore until independently reconciled and cleared. A matching backup or copied lease cannot authorize release.

Supply the current generation as `writer` and a fresh asynchronous `read(signal)` that honours cancellation. Return `undefined` to withhold. Clearance binds `pool`, `owner`, `generation`, `zone`, `clearedAt` and `expiresAt` in Unix milliseconds for the two times, and `seals` containing 1,344 ordered `{ bucket, digest }` records. Use the telemetry projection's lowercase SHA-256 of the UTF-8 PostgreSQL JSONB text of each entire interval row. Ledger supplies no authority.

Both rolling periods must be complete with equal exposure. The fixed weeks need 24-hour local days. Every day must have activity and each active quarter needs its own pool evidence. Every populated team and team, provider and model combination in both fixed weeks must independently qualify, even outside the maximum. Retries, unsuccessful attempts, unknown usage, changed overlap or incomplete evidence withhold the pair. The optional check has a one-second budget and rechecks the writer and expiry. Existing rolling totals and their disclosure rules stay unchanged.

## Permissions

Agents may read maintenance state only. Deny `ledger::tools::report`, `ledger::usage::report` and `ledger::evidence::put` to agents. Both internal reports check for the caller name `gateway`. Turn intake, interval closure, operational counters and detailed usage reports have no engine call surface. Function payload tracing is disabled.
