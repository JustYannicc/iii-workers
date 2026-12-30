# Managed team vault

Keep the pool writer’s clock within one second of PostgreSQL. The writer is Pools in the managed layout and Gateway in the legacy task. If they read different quarters and their samples are more than one second apart, admission fails and the writer stops. Check both clocks before restarting.

## Reading the team page

The page opens with **Left right now** and the dials. **Refresh** beside the pool's status reads every panel again except the capacity forecast, which replays the same history as the dials. A panel still being read is not asked twice. A panel whose own read failed offers **Try again**. Balances and the pool's status leave that to **Refresh**, and balances are also read again within a minute. Headings stay in place during a refresh.

A pool that is minutes old has few figures. Balances come when a quarter hour closes, a dial after two complete weeks, and a Health level once two quarter hours in a row agree. Usage figures come 65 minutes after the first full local day, and tool counts on Tuesdays. Each panel says so.

## Subscription balances

`gateway::team::live-limits {}` reads [pooled subscription balances](../watch/README.md#administrator-view-of-subscription-balances) from Watch for the administrator console. A balance measures a single limit. Another limit, a hold or a busy route can still prevent a request. A partial reading covers only the stated number of subscriptions. A row also says how many subscriptions do not have that limit.

In **Left right now**, the sections show the number of subscriptions and the fill shows the pooled balance. Above 24 subscriptions the bar groups sections and shows the count. Hover, focus or tap a live row for its first reset. The amount restored appears only when all measured subscriptions reset together. The lighter end of a snapshot bar shows the whole ten-point band. Its colour uses the lower edge, so a band that crosses the reserve warns early.

The visible page reads stored balances every minute while it has live rows. A page with only bands waits for the next quarter hour. A reading stays during the next read until it expires, then disappears until a fresh one arrives. Without any, the section says so.

Restrict the console, engine and logs to administrators and disable trace payloads. The read carries no account identifiers, individual segments or paired reset times. Watch decides whether to show live percentages from the number of people enrolled. A live percentage can reveal a single measured subscription’s balance. If two subscriptions are measured and an administrator knows one is empty, twice the live average gives the other balance to within rounding.

For small teams, Watch sends only ten-point bands at quarter-hour closes and omits reset times. This rule covers live percentages and leaves the [separate report of exhausted Claude weeks](../watch/README.md#administrator-view-of-claude-limits) unchanged. Both functions refuse observers and deny agents. The [projected dial](#projected-spare-quota) still shows whole percentage points for small teams because it replays completed weeks.

## Claude weekly limits

**Limited** on Health means some Claude models may still work as a last resort. For example, an account out of Opus for the week may still serve Sonnet. Shared subscriptions get no exception. Health confirms the level at two consecutive quarter ends. It shows neither which requests used this option nor when a family limit resets.

Health uses the balance after settled charges. If those charges bring a week to zero before the provider reports zero, Health can show **Limited** while the Gateway still refuses the exception. A request also has to fit every applicable limit and pass the final checks. For a managed pool, [stop and upgrade the whole set together](../../examples/pool-runtime/managed/release.md#5-rehearse-replacement-and-rollback). An older Gateway can reject the new level and show a failed Health read.

On the team Models page, **Latest Claude limits** groups accounts by the family that ran out and the models that might still work. “Out for the week” refers to the spendable balance after settled charges. It does not mean the provider has confirmed a zero. This panel reads the latest scheduled sample, so Health can take longer to change.

Read each family's reset times separately. A time applies only to the number of accounts shown beside it. The page uses your local time, rounded up to the next whole minute if necessary. A missing reset says the time is unknown. A missing or stale reading gives no estimate. The page reads again about once a minute, and **Refresh** checks at once. The page clears old results on a failed read, at the first reset or when an observation reaches two minutes of age.

Restrict iii, its logs and the console to administrators. A reset time can suggest when someone started using a subscription. In a small pool, an administrator with outside knowledge may recognise an account. The page sends no account label, request or member information. The model endpoint has no access to this read. Both `gateway::team::claude-weeks` and `watch::claude-weeks` deny agents.

To check whether a request actually used a last resort, look for `pools.claudeFallbackObserved: true` on the private `pools::status` wide event in the engine logs. A Claude request reached the provider as a last resort during this writer run. The provider may have refused it. The field stays on later status events until the writer restarts. Its absence means there is no confirmation.

## Planning on this machine

On a configured team Models page, planning warnings appear below the capacity forecast, even if the gauges or forecast cannot finish. [Watch’s timing check](../watch/README.md#sizing-watch-on-linux) explains how to check the machine after setup or restart. A slow plan can call for more CPU or fewer accounts. A history warning calls for fewer accounts or quota windows. The warning never changes Health or triggers an alarm.

The page reads `gateway::team::planning-status {}` independently on opening and every 30 seconds after an answer or failure. A refresh keeps existing advice only until expiry. A failed read removes the old result and offers **Try again**. If Watch is older and lacks the read, check its private health file. A clear result, disabled sampling or an unconfigured Gateway hides the panel. Personal mode never requests it.

Both the Gateway read and `watch::planning-status` refuse observers and are denied to agents. Keep the engine, console and logs restricted to administrators. Gateway checks the engine’s app caller and Watch checks Gateway’s worker name. These checks rely on trusted connections to the engine. The model endpoint has no route to the planning read.

## Projected spare quota

On a team Gateway, the Models overview calls `gateway::team::gauges` with speed, subscription counts and live updates on opening and again on **Refresh**. It shows [Watch’s projection](https://github.com/JustYannicc/iii-workers/blob/main/workers/watch/README.md#projected-spare-capacity) for the people enrolled now. The needle shows the whole percentage of quota that could have been held back while serving past demand. The mark shows the reserve. Each gauge gives the extra accounts needed and, for a shortfall, how many would still be needed without a reserve. A limiting minute or reset window belongs to the replayed history.

The thicker part of the dial shows the current state. Green means above the reserve. Orange means at or below it. The red quarter counts extra accounts needed even without a reserve. Zero spare sits where red meets orange. Each tick into red means one more account, up to four. Beyond four, an arrow appears at the last tick and the card still shows the count. Open **Details** to see how many accounts would also restore the reserve, the limiting window, reading time and history, or to jump to the full forecast. A rounded 0% can still be orange when demand fits. A grey dial has no estimate.

If some requests hit account limits, or one of the last four weeks is incomplete as after a restart, **At most** shows an upper bound on spare quota. The red **At least** count shows how many more accounts the measured work alone needs even without a reserve. Growth is excluded until the affected weeks leave the history, so the dial can jump when the regular projection resumes. Apps opt in with `bounds: true`. Older readers see an unavailable dial. If nothing was refused and only minutes are missing, **Details** and the forecast say so, and when the usual number is back. Apps opt in with `gaps: true`.

While an account is signed out or an administrator has taken it out, the dial has no figure and its status line says so, such as **1 of 4 accounts disconnected**. The forecast asks to restore it and names a minimum at most. Both need every account.

If an account could not be read, the dial stays and its status line says how many, such as **1 of 5 accounts not measured**. It counts that account as unused, so there may be less spare quota. The forecast shows a minimum (**≥**). Apps opt in with `accounts: true` beside `bounds: true`. With fewer than three people enrolled, the dial is withheld and only the number of accounts not measured appears.

A Claude seat without a weekly limit for all models is [kept apart](https://github.com/JustYannicc/iii-workers/blob/main/workers/watch/README.md#an-account-without-a-weekly-limit). Dial and forecast show the other accounts and say so, for example **Enough · 1 kept apart**. The figures hold while that seat goes on doing its share. **Plan for more people** gives the reason instead of a count. Apps opt in with `apart: true`.

**Details → Change** opens Watch’s **Capacity reserve (fraction)** setting. The default is 0.2 for 20%. The next successful monitor check saves the new reserve for both the dial and the forecast. Refresh each open view after that check. No restart is needed.

A surge replaces the status line with a speed multiple. The dial multiplies the ordinary load (100 minus the spare percentage) by that multiple, up to ten. An estimate of 60% spare at double speed shows 20% spare. Zero means the higher pace could exhaust quota. A surge alone cannot establish how many accounts are missing. Open **Details** for both readings. A later refresh clears the speed when recent use no longer qualifies. Watch withholds speed and the adjustment for fewer than three enrolled people.

Two or three complete weeks give a limited estimate. Four give the full history. A provider waiting for its first reading, still learning, missing quota or past its first reset (Claude aside) or two-minute deadline has no needle. If a reading is incomplete, the page shows how many accounts lack measurements when Watch can tell. When Watch returns a reusable projection, a visible tab refreshes the readings about once a minute and on return. Hidden tabs stop polling. A failed live refresh clears the figures and retries once on the next visible minute. If that also fails, select **Try again**. **Details** shows the age of the projection separately from the observation time. If Watch cannot verify the comparison weeks within the refresh budget, **Details** says **Live speed unavailable** and the needle shows the ordinary projection. Older workers or a read without a reusable estimate keep manual refresh.

An app that can display speed may send `{ "speed": true }` to `gateway::team::gauges`. Only that request can return [Watch’s quota speed multiple](https://github.com/JustYannicc/iii-workers/blob/main/workers/watch/README.md#projected-spare-capacity) on a fresh estimate. Request `{ "subscriptions": true }` for the count of subscriptions represented by the full dial. Both options can be combined. Gateway falls back to the ordinary read when an older Watch rejects the options. Administrators who know only one person was active may infer a burst even when three or more people are enrolled.

The app-only read counts measured, unsupported and temporarily unreadable accounts separately when Watch can identify them. Administrators who know who was active may infer usage in a small pool by comparing projections with usage totals. The read exposes no individual or request records. Agents cannot call it.

The monitor, forecast and gauges share a single planning slot. If the slot is busy, the page keeps the loading message and retries once after ten seconds. Both attempts share the original 25-second deadline. A timeout or any other failure stops the retries. Missing team settings return `TeamNotConfigured`. Other failures carry no projection.

## Capacity forecast

On a Gateway that serves its team page with team settings, iii's Models page shows "Do we have enough accounts?" from Watch's planner. Select **Show forecast** to run it. This keeps the page from starting two costly replays when it opens. Once open, the forecast refreshes when you return to the tab. As with Health, the startup that gives the Gateway those settings is a separate change: until then every team read answers not configured and no team panel is drawn. It shows the same section, heading, rows and verdict chips as the personal page. For each provider it gives a verdict for the people enrolled now and the accounts they need. A **Plan for more people** field adds a second column for that many more people, with the monthly cost of both. In both columns, **more** counts from the accounts you already pay for. Watch supplies the maximum for this pool. The form shows it and disables **Plan** for larger additions. If the limit changes before submission, the page shows the new maximum so you can enter a smaller number.

For Claude the number for more people is an estimate, so the page says **about** in front of it, of the accounts to add and of the monthly cost. [Count at least one account more](../watch/README.md#claudes-number-for-a-larger-team), and look again when half of them are there. The number for the people enrolled now has no **about**: in that measurement it was never too low by more than one.

A **≥** figure is a minimum number of accounts in total for that column’s headcount. The page explains whether requests were refused, minutes are missing from the record, for example after a restart, or the team is too large for a full forecast. **Not enough** means the minimum for today’s team exceeds the paid count. **Review** means the minimum alone cannot tell you whether the current pool is sufficient. A dash gives no minimum and can include small amounts of usage.

- **Who sees it:** everyone who can open iii's console, call its functions or read its logs. All of them are administrators. Team members reach only the model endpoint, which carries no iii function, so they cannot reach the page or `gateway::team::forecast`. Agents are denied both `gateway::team::forecast` and `watch::forecast`.
- **What the separate forecast holds back:** the planner's figures derived from measured usage (baseline, demand, weekly and peak gaps, binding time). Watch sends them as null ([Watch's README](https://github.com/JustYannicc/iii-workers/blob/main/workers/watch/README.md#capacity-forecast)), and this panel leaves them out. Asking for many sizes one after another still narrows the demand per person, since `required` steps where demand crosses an account.
- **Reading it:** a read takes several seconds, and **Plan** waits until it ends. The forecast retries a busy slot just like the gauges. If the planner stays busy, is unavailable or misses its deadline, the panel offers **Try again**. For current enrolment, `learning` shows **Learning** and `review` shows **Unavailable**. Read the reason. The planner may have reached its search limit. An unsized addition says **Not sized yet** unless Watch skipped exact placement. In that case the page shows the [weekly minimum](../watch/README.md#weekly-minimum) or says no weekly minimum is available.
- **Without monitoring:** without Watch's monitoring the panel stays in that failed state. A gateway with no team settings draws no team panel at all.

## Administrative delivery

In the packaged release, read the [private host history](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/supervisor.md#read-the-private-host-history) for a failed launch. Check the writer refusal group and preserve existing history before setup or replacement.

The managed Pools worker starts delivery and monitoring after lease recovery. Allow two extra PostgreSQL connections, one for each loop. Provision one private `events_admin_outbox` per pool before starting either worker. Verify that Access and Pools resolve that name to the same underlying table. Pools cannot check Access’s database search path. Separate queues can leave key revocations pending while Pools reports healthy. In addition to producer and lease permissions, grant Pools SELECT and DELETE on the outbox and UPDATE on just the retry columns (`attempts`, `retry_at`). Keep the lease long enough for a send. Pools requires more than 2.5 seconds left at dispatch. The default 30-second lease and five-second renewal leave room.

Run Events with `EVENTS_MODE=admin-only` and a private `EVENTS_DATA_DIR`. Set `EVENTS_ADMIN_KEY_FILE` on both workers to private copies of the same 32 random bytes encoded as 64 lowercase hex digits (0400 or 0600). Keep trace payloads off, restrict engine and log access to administrators and deny agents access to Events. Set `POOL_AUDIT_HEALTH` to its own absolute file in a private directory for this generation.

Check `events::search` for an expected operation, such as `model.disable`. Only an exact search match lets the writer remove a pending row. Retry delays can change arrival order. Read by event time. A planned drain stops delivery before the final usage pass. The next owner resumes pending rows.

Have an independent supervisor alarm on `healthy: false` or a missing, malformed, future-dated or over-90-second-old reading. In the packaged release, read `/health/audit.json` in `pools-observer`. The launcher emits no audit metric. The worker samples every 30 seconds after the previous check. A pending row with two attempts or an age over one minute turns the sample unhealthy. So does a failed read or missing delivery privilege, even on an empty queue. If Events was down, restore it with the matching key and recording enabled. Check for fresh healthy readings and confirm the expected events. Leave queued rows in place and never repeat an administrative action to repair its index.

## Restarts and daily usage

A frozen Pools process can keep its worker name after the lease expires. With a six-second test lease, the next generation took 63 seconds on iii 0.28.0 defaults and about 7.3 seconds with a [six-second timeout on the Pools listener](../../examples/pool-runtime/managed/README.md#release-a-frozen-workers-name), including a seven-second wait before launch. After a process kill the replacement was ready in about 8.47 seconds including a 7.5-second wait. The default database lease lasts 30 seconds. See [Pools recovery](../pools/README.md#recovery-time) before changing either timer. Keep team traffic closed until the replacement is ready.

Batch planned restarts. The replacement cannot reconstruct the previous writer’s proof of deliveries and witnesses. Even an idle takeover leaves the opening quarter unsealed. A restart during a long request can cost up to five more closed quarters, about an hour and a half of usage in total instead of fifteen minutes. That bound assumes healthy clocks and maintenance within the 65-minute budget. Longer outages can cost more. Reports that need every seal still withhold the affected days. For three people or more, the capacity forecast shows [a minimum](../watch/README.md#after-a-stop) until the week of the restart leaves the last four.

The first writer using restart tracking starts with the next whole PostgreSQL quarter. Earlier holes stay missing. Each replacement reserves the unprocessed quarters through takeover under the new lease. The scheduled close pass reconciles the closed quarters separately from the opening quarter, so a new call after midnight cannot keep yesterday waiting. A lost quarter never supplies a seal, witnesses, cells or evidence of inactivity. If the clocks disagree about closure, a delivery is missing or a range is incomplete, the writer leaves it pending.

**Setup and restore.** After recovery, check `pools.restartTracking` on the private `pools::status` wide event in the engine logs. The reply and health files omit it. If the field is missing, the mode is unknown. Startup can fail before the writer reports its mode.

- For a new pool run [database setup](../../examples/pool-runtime/managed/database.md) with `node workers/pools/src/setup/database.ts init` before startup. This version of setup creates the four tables. Repeat setup with the workers stopped before upgrading or starting a restored pool. If an earlier writer owns `gateway_usage_writer` and setup reports a missing grant, run `grant-restart-coverage` as `pool_writer`, then repeat `init` as the database owner.
- An older or standalone database that never had these tables runs without tracking. Restart days stay missing. This version has no operator command to add tracking to that database. The writer chooses its mode once on startup.
- If tracking was on and the tables are gone, stop the pool and restore its history first. Setup refuses an incomplete installation. Losing all four tables looks like an older database to the writer. A partial group or incompatible layout refuses startup.

The writer needs schema USAGE, SELECT and INSERT on `gateway_usage_progress`, `gateway_usage_ranges`, `gateway_usage_admissions` and `ledger_usage_losses`, UPDATE on just `generation` and `next_bucket` in the progress table and UPDATE on just `finalized_at` in the ranges table. Give Ledger maintenance SELECT and DELETE on the last three tables. The [dashboard report](../ledger/README.md#dashboard-usage) also needs to read progress, attempts and the writer’s generation. On new managed installations setup owns `gateway_usage_writer`, grants the writer SELECT, INSERT and UPDATE(generation), and grants Ledger only SELECT on the generation. Back up and restore all four with the writer claim, outbox and Ledger at the same cutoff. Never fill missing rows by hand or run an older writer against active tracking.

A database operator can check for a takeover even when nobody used the service. The quarter is the PostgreSQL time at the start of recovery, rounded down to 15 minutes. Read it in Ledger’s reporting zone. Set `LEDGER_ZONE` on Ledger and the writer to match Watch’s `policy.zone`. Check the previous shutdown time for earlier gaps. Too few contributors alone never produce a takeover record.

```sql
SELECT generation, to_timestamp(quarter / 1000) AS takeover_quarter
FROM gateway_usage_takeovers ORDER BY generation DESC;
```

In the packaged release, check the private writer snapshot for `usage_coverage_gap`. The warning can precede the journal commit. After the first generation the worker creates `gateway_usage_takeovers` on first use and appends the pool, generation and quarter. Give the worker creation rights in its own schema for setup. Once provisioned, this table needs only insert access from the worker. Restore the table with the other pool tables. No function reads it or relies on it for recovery. A database fault or missing permission can leave the history incomplete. The lease expiry changes on renewal and cannot tell you when the writer started.

On a planned stop the writer takes no new turn and lets running ones finish:

- **A new model request** gets HTTP 503 with `Retry-After: 5`, a new WebSocket too. Nothing was sent for it. A turn on a WebSocket that is already open gets an `unavailable` error event, and the socket stays open until the writer ends. New sign-in and administrator requests get 503 as well.
- **A running answer** counts until its caller has the ending or has left. Until the cut below, the lease stays that long. A WebSocket without a running answer does not count. A request still waiting for an account is refused.
- **A sign-in step or an administrator change that is already being carried out** gets a fifth of `POOL_DRAIN_MS`, at most five seconds, to store its result. That time is part of the drain. A disconnect that a stop cuts leaves the account closed. Repeat it after the start.
- **An HTTP request cut before the first byte of its answer** gets 502 with `x-should-retry: false`, also when the writer loses its lease. It may have run and may count against the quota, so do not send it again without checking. A WebSocket closes instead.

With the default 90-second `POOL_DRAIN_MS`, the writer interrupts calls still running at 85 seconds. It waits for settlement, flushes receipts and seals closed quarters until 89 seconds, leaving one second to release the lease. If calls finish sooner, maintenance starts sooner. For other budgets of at least 5000 ms, reserve five units of `min(1000, floor(POOL_DRAIN_MS / 25))` milliseconds, four for settlement and maintenance and one for release, capped at `POOL_RENEW_MS`. Below 5000 ms, calls can use the whole drain budget. An unfinished call then prevents the final pass and release. Otherwise release can take up to one additional renewal interval.

Only quarters already closed when the drain began can seal. In the first second of a quarter the writer also skips the preceding quarter because the database clock may still be there. A pending receipt blocks its quarter. A stream interrupted after dispatch settles like a client disconnect. Its receipt can be delivered and its quarter sealed, but unknown counters contribute no measured tokens and cannot qualify a caller. After a forced cut, an undelivered attempt (including a pending retry), unfinished settlement, failed or timed-out pass, or outstanding vault swap leaves the lease to expire. Committed seals survive. A successor can deliver remaining receipts but cannot recreate a missing seal.

Committed usage and quota charges survive independently of the daily figure. The replacement delivers outstanding receipts without resending requests. An interrupted request can have unknown usage. The report cannot verify a provider’s bill. The `ledger/queries` comparison requires every seal and returns the affected period as missing. Only `ledger::usage::report` accepts a finalized loss in place of a missing seal. Once all quarters are accounted for, the day reads complete and includes only the remaining certified usage. This applies to each day separately across midnight. A pending or unexplained gap still costs the day’s figure. Longer windows skip missing days but keep their enrollment in the denominator.

## Vault

In the vault protocol, “gateway” means the pool writer. In the managed layout, Pools owns the lease, handles refresh claims and interrupts outstanding dispatches on a confirmed final retry.

The managed worker journals every account change before sending it to the vault. If an older journal lacks `phase`, have the table owner migrate it before starting the restricted writer. The migration adds `phase`, `claim_digest` and the `abandoned` outcome. Give the worker exclusive access to each configured record. A change takes the slot out of selection while existing turns finish. The journal keeps the phase separate from the outcome.

| Journal state | Meaning | Recovery |
| --- | --- | --- |
| `disconnecting`, any outcome | The writer stopped new routing and is clearing the subscription. Starting the hold reconciled any earlier unresolved change in the same transaction, so its own late completion refuses. A writer from before 79c5c80e82 marks an interrupted hold `uncertain` at its startup. | Keep the hold through timeout, restart and rollback. Only a confirmed clear releases it. Never reconcile it by hand: repeat the disconnect. |
| `disconnected`, `applied` | The writer verified a credential-free, versioned empty record. | A fresh sign-in must replace that exact record before routing resumes. The journal then marks the disconnect `superseded`. |
| `draining`, no outcome | The writer is waiting for the last hold. No swap has been sent. | On timeout the writer restores any prior claim, otherwise it abandons the change. A replacement treats a prior claim as uncertain. |
| `abandoned`, `abandoned` | The credential is unchanged. The slot is eligible for selection again. | Check the credential's expiry before retrying. |
| `pending`, no outcome | The slot was idle. The swap may already have reached the vault, or waits for the store. | Wait for the writer. A replacement marks the result uncertain. |
| `claimed` | The refresh claim was applied. The provider may already have consumed the previous refresh token. | Only a matching commit in this generation with no live holds skips the drain. It carries the new credential, or the old one [when the provider can't have replaced it](../../examples/cliproxy/README.md#when-a-renewal-fails). If none comes within three and a half minutes, or the one that comes can't be carried out, the writer marks it `uncertain`. A restart keeps the slot excluded unless it can confirm a later commit. |
| `pending`, `uncertain` | The writer could not confirm the result. | A replacement can confirm a tagged refresh commit. Otherwise reconcile the slot before using it again. If this was a sign-in replacing a disconnected slot's empty record, reconciling leaves the slot held behind its `disconnected` row: disconnect it again, then sign in. |

At startup the writer adds the nullable `disconnect_actor` column and widens the phase constraint to include `disconnecting`, `disconnected` and `superseded`. Both are additive: the unique index for open changes is unchanged, so a slot still has at most one unresolved row, and the previous release's writer starts, reads and writes on a journal this one has used. The journal keeps the initiating Access caller in `disconnect_actor` so a retry can attribute the clear. Restrict read access to this table. Upgrade the writer and proxy together.

The previous release knows disconnecting: its writer keeps an interrupted disconnect held and its proxy reads the vault's empty marker. A rollback serves every slot but one whose record it cannot read, see [release.md](../../examples/pool-runtime/managed/release.md#5-rehearse-replacement-and-rollback). Code from before 79c5c80e82 does not know disconnecting, and was never installed as a release.

The first grant or credential change to reserve a slot holds it across all providers. A vault operation, including either step of a refresh, returns `GrantBlocked` with reason `grant_open` while a grant is active. Check the [grant phases](#grants) before retrying. An `uncertain` or `quarantined` grant blocks swaps indefinitely, even after restart, until an operator reconciles it. If the writer cannot read a configured grant store, or a store appears under a writer started without one, the reason is `store_unavailable`. Check the schema and permissions, then restart with the correct store. A writer started without grants checks only for the presence of a store. These reasons are internal to the operator path. The vault socket still returns an empty HTTP 403.

A plain vault read has five seconds in total, including admission and secret lookup. If it times out, the vault returns HTTP 403 with an empty body. Probe tickets and writes keep their own deadlines.

### Requests to the secret store

A store such as 1Password limits how many requests it takes. The writer therefore reads a record in full only when something can have changed. For each record it has read itself it keeps a mark: a keyed hash of the sealed record, the `fingerprint`, `created_at` and `updated_at` that `secrets::get` shows, and the time. The proxy names the record it already holds by the same hash, and the writer answers `204` when that is still the slot's record. A mark is never a credential and never opens a slot. Every read still checks the lease, the journal, the vault key, the record's storage worker and its only reader.

| When | What the store is asked |
| --- | --- |
| Readiness, inventory, a request, a live answer of a subscription account | Nothing |
| Every 10 minutes | One vault lookup, by the store's worker |
| Start or replacement of the writer | Every record, twice |
| A write, or a change that `secrets::get` shows | That record |
| 45 minutes after a record was last read | That record, once |
| A sign-in or a sign-out | That record |

Requests in a day, reads and writes together, counted by `tests/vault-read-count.test.ts` for accounts whose credential renews every six hours. Traffic adds none. 1Password does not say how many requests it counts for one call, so keep room.

| Accounts | Requests a day | An ordinary hour | The hour all accounts renew | One start |
| --- | --- | --- | --- | --- |
| 3 | 367 | 9 to 12 | 42 | 7 |
| 10 | 885 | 16 to 26 | 126 | 21 |
| 20 | 1625 | 26 to 46 | 246 | 41 |

**When the store fails.** Every try that does not bring a usable record counts as a failure, whatever ended it. That record rests for 5 seconds, then twice as long each time, up to 15 minutes. A renewal the store refused rests the same way. All tries after a failure also share one budget, 960 a day once the first two for each account are used. A store whose own status says that it is not serving gets no reads: only its status is asked, up to 5 minutes apart. `tests/vault-failure-count.test.ts` holds 20 accounts under 5,000 requests a day for a store that refuses everything, hangs, comes and goes, takes no writes or tells no status.

**Metered service slots are not covered.** The proxy never keeps their key, so each inventory and each request reads it. The minute check alone makes about 1,440 reads a day for each, a request adds up to three, and one that is not activated also reads its activation. At the limit such a slot is out at once, since nothing can confirm its key. To fix both, the proxy would have to serve an inventory from its last reading while the mark of the key holds.

How soon a change is noticed:

- A sign-out through the pool stops the account at once, live answers included, even if the store does not answer. The account stays closed across a restart and reads `disconnecting` until a repeated sign-out has cleared the record.
- A change made through the secrets worker, or by another writer, at the next check: within 5 seconds for a live answer, or 10 if the store hangs just then.
- An item edited or deleted in the store itself, within 60 minutes while the store is not over its limit. Deleting an item does not end the provider's own token. Sign the account out, and revoke it at the provider. A restart reads every record again.
- A store token that was revoked, within about 10 minutes for a store whose worker reports it, and within about 25 if its worker does not understand the refusal. A request limit in between comes first: then the row for `limited` below counts until it ends. From then on only the store's own `ok`, or a read it answers, opens the accounts again. Live answers end up to three minutes later, as after any refusal.

What the pool does depends on the state of its store alone. `answers` in `vault-marks.ts` is this table in the code, and `tests/vault-store-table.test.ts` holds each cell.

| The store | New request, readiness | Live answer on a replaced record | Renewal that is due | Sign-in | Sign-out |
| --- | --- | --- | --- | --- | --- |
| Fine, or not asked yet | Served from the last read. A due record is read. | Ends | Starts | Starts | Closes at once, clears the record |
| `limited`: over its request limit | Served for 25 hours after the last read | Ends | Not sent, no live answer ends | Refused | Closes at once. Repeat it later to clear the record. |
| `unreachable`, as its worker says | Served for 60 minutes after the last read | Ends | Not sent, no live answer ends | Refused | Closes at once. Repeat it later to clear the record. |
| `not_understood`: it answered, and its worker does not know the words | As `unreachable`, for 10 to 15 minutes. Then as `refused`, unless a read worked. | Ends | Not sent, no live answer ends | Refused | Closes at once. Repeat it later to clear the record. |
| Silent: its worker says nothing and tries fail | Served for 60 minutes after the last read. Tries go on, ever more rarely. | Ends | Tried now and then. While tries fail, no live answer ends. | Refused | Closes at once. Repeat it later to clear the record. |
| `refused`: it took the pool's access away | Not served until the store says ok or answers a read | Ends | Not sent, no live answer ends | Refused | Closes at once. Repeat it later to clear the record. |

**An answer that the store's worker does not understand** is most likely a refusal in new words, and could be something harmless. So the pool serves on and tries to read each record once, a minute apart, then one every 5 to 15 minutes. A read that works outweighs the answer for 10 minutes. If none did and the worker still says so 10 minutes after the first time, the store counts as `refused`. Looks are up to 5 minutes apart, so that takes 10 to 15 minutes. Being unreachable or silent in between does not start the time again. The store's own `ok` or a read that works does, and opens a closed pool. A limit starts the time again too, but opens no pool that this has closed: 1Password [counts the daily limit](https://developer.1password.com/docs/service-accounts/rate-limits/) for all service accounts of an account together, so it does not show that the pool's own token still counts. A pool closed like that waits for the limit to end. A closed pool goes on trying reads while its store answers like that, and comes back by itself. `tests/vault-not-understood.test.ts` holds it.

A writer that starts while the store does not answer has read nothing yet and is not ready until it does: do not restart one to get past a limit. After the store answers again, allow up to 5 minutes, and with 1Password up to an hour, which is the longest its worker waits between tries, unless 1Password itself named a longer time. An account whose record nobody can vouch for is out alone, for example after a renewal with an unclear end, a sign-out or a change during the outage. The others go on for the time in the table. It serves again only once its record has been read. The pool is not ready if no other subscription account is left that can serve, in every state of the store, so also once every last read is 25 hours old at a limit. An account whose access has ended can’t serve either. The proxy says so of the record it names, since only it can open one. A new writer has read nothing yet and still needs every record once.

**If an item was deleted in the store,** a running pool goes on without that account, but no new writer becomes ready, neither at a start nor at an automatic replacement. A sign-out closes the account and cannot clear a record it cannot read. Write an empty one over it with `secrets::set`, name `pool.<slot>`, value `empty` and `pools` as its only consumer, then sign the account in again. If it was signed out meanwhile, repeat the sign-out first. A metered account's key (`pool-key.<slot>`) needs its real value back instead.

**An account that is only due for its next read is not in doubt.** All accounts are due together, 45 minutes after a start. Requests and readiness go on with the last read, which counts for 60 minutes, and the store is asked beside them. So a slow store holds nobody up in that round. `tests/vault-due-round.test.ts` holds it. An account that was just changed, by a sign-in for example, has no such last read. Until it has been read once it is in doubt.

**While an account is in doubt and the store hangs,** the writer tries its record again after 5 seconds, then ever more rarely. During such a try the pool is not ready for up to 5 seconds, and new requests get HTTP 503. Running answers go on. That is no fault, and it is too short for the supervisor to stop the pool. A live answer on the account in doubt itself ends within about three minutes, or at the next check if its record was replaced.

A renewal has two writes. If the store does not take the second one, the writer keeps the sealed credential in memory and tries again for up to 90 minutes. The account is out meanwhile.

- **The store refuses the write,** at its limit for example: the next try comes after a second, then four times as long each time, at most 10 minutes apart. That outlasts an hourly limit, also with the pause of up to 32 minutes that the 1Password worker then still makes. It does not outlast a daily one.
- **The store does not answer,** or the write runs into its time limit: the writer looks every ten seconds whether it landed after all. Otherwise the next try comes after 5 minutes, then after 10, 20 and 40, and a last one after 90 minutes in all.
- **The store confirms the write, and the read that checks it fails:** the write is not sent again. The writer looks again after a second, then ever more rarely, as after a refusal. If nobody can read it for 90 minutes, the account is `uncertain`, but its sign-in is stored: a replacement writer that can read it takes the account back.
- **A sign-out** wins over a waiting write.
- **A pause of the lease** during the wait is waited out. A write whose first or last try falls into a pause is refused, and the account is `uncertain`.
- **A planned stop** gives the write one last try. It is not sent if the lease is paused just then.

A store that hangs may finish a write after the writer gave up on it. That changes nothing, also after a sign-out: `secrets` keeps its own pointer to the item that counts and never moves it for a write it gave up on. The late item stays behind in the store, holds a sealed sign-in, and nothing deletes it. Expect up to six for each such write, or fifteen behind a 1Password Connect server, which reports a write it could not confirm as refused. `iii call onepassword::items` [lists such items](../onepassword/README.md#items-left-behind).

**A limit that lasts longer than 90 minutes costs the account its sign-in.** 1Password's daily limit can last up to 24 hours. It only hits an account whose renewal was already under way when the limit began: none starts while the pool knows of it. Such an account needs a new sign-in once the limit is over.

If the store still does not take it, or the writer is killed or replaced before the store has it, the credential is lost. The account is `uncertain` and stays out until it is [signed out and in again](#reconciling-a-held-slot).

A renewal the provider did not decide costs the same 10 requests as one that succeeds, because the old credential goes back into the store. Fourteen accounts of a provider that gives no decision cost about 150 requests in the first hour and 800 in a day.

The operator report shows the state as `secretStore`. While the pool is not ready for the store alone, a managed pool waits for it instead of being stopped. That takes the word of the store's own worker (`auth_failed`, `permission_denied`, `vault_not_found`, `not_understood`, `rate_limited`, `unreachable` or `connect_server_unreachable`), and nothing may have failed but reads that only the store could have answered. After an outage the worker's `ok` alone does not end the wait: 1Password's says so for ten minutes from the vault it remembers. The store has to answer a read first, or eleven minutes have to pass. `tests/vault-store-away.test.ts` holds it.

It also waits once the access of every account has ended and the store is what stops the renewals: it is away by that same word, or it refused a write within the last 45 minutes and took none since. The second counts only while its worker answers, one missed answer aside, and not in a pool with a metered account, which still serves then. A renewal that the store refuses doesn’t end the wait. One that it takes does, seconds before its account serves again if the provider renews it. An account that is only drained for one keeps the pool ready. This starts ten minutes after a writer’s first full check, so that a start succeeds, and not with `POOL_DB_PAUSE_MS=0`, where nothing would wait. The writer’s inventory runs every minute during the wait and tries the renewals, and the first one that succeeds ends it. While the store is well, or if its worker says nothing, ended accesses never close the pool: a renewal is on its way, or the provider or a person has to act. Used-up limits never count, since that access goes on. `tests/vault-access-ended.test.ts` holds it.

Known limits:

- When a trouble begins, one live answer can be ended for a renewal that then fails, because nobody knows of the trouble yet. While the store takes no writes the same can happen again 15 minutes after the last refused write.
- At a limit that has lasted more than an hour, a status answer that is missed, says unreachable or is not understood pauses the accounts until the next look, 15 seconds later. The proxy keeps their records meanwhile.
- With a store whose worker has no status function, a busy account's renewal can wait up to 15 minutes after a failed try, or until the account is idle.
- An account signed out moments ago can be reported as unsure instead of refused if the journal did not answer in time. Nothing is served either way.
- Refused writes count for the whole store. If they come from one account, whose item was deleted for example, a busy account's renewal waits too, for about 75 minutes or until it is idle. And if the access of all the others has ended for another reason, the pool names the store as the cause until 45 minutes after the last refused write.
- If the store works although its worker never understands its answers, and a provider renews no account, a pool whose accesses have all ended names the store as the cause instead of the provider.
- A renewal whose first write runs into its own time limit while the store hangs is `uncertain` at once, and the account waits to be reconciled. A second write that does so is looked for and sent again.
- A revoked store token is learned from the readiness check. If that already fails for another reason, no new request is served, but a live answer can go on for up to an hour.
- An item edited in the store itself during a request limit is noticed only when the limit ends or after 25 hours.
- After an answer that 1Password's worker does not understand it signs in again. If that sign-in meets a request limit, writes wait for the end of the limit too, not only reads, as after a refused token. A renewal that was already under way then waits with its sealed credential in memory, as described above.
- A record that is due has up to eight seconds to be read, or the try counts as failed. If the store steadily needs longer for each read, accounts drop out 60 minutes after their last read, for up to about an hour. Once a last read is older than that, requests wait for the new one, and it has only 3.5 to 5 seconds.
- Metered service slots read their key each time and are out as soon as the store does not answer.

On a first attempt, a writer that cannot get a usable account reading returns HTTP 503 with `inventory_unavailable` and `Retry-After: 5`. Wait five seconds before trying again. This is a polling interval. It makes no promise about when a reading will return. A renewal, an account held for a change or an inventory timeout can cause it. One exhausted account and one unreadable account cannot establish that the pool has reached its limit. A usable alternative still wins, also when the chosen account begins to renew its sign-in right before the send: the request then gets one other account. If that one cannot serve it either, this answer stays: the first account is back in a moment.

An account whose reading cannot be used is left out by itself, in all its models. The other accounts keep serving, the page counts it as unreadable, and `usageShape` in the operator report shows why, for example `claude_invalid_usage`, `claude_week_unclear` or `codex_invalid_usage`, once the scheduled read, which runs once a minute, meets the reading. Keys that share its balance are left out with it. An unusable metered key closes its provider, because all its keys draw on one budget. The Gateway still refuses the proxy's whole reply when it is not a list, when a row does not state its configured account, model, billing or restriction, when rows of that provider contradict each other, or when no row is usable.

The writer gives this answer only before a provider send, after releasing any reservation. On a WebSocket, the settled error event carries the same status and code. A provider throttle, cooldown or confirmed shortfall can still return 429 `capacity`. Its `Retry-After` is at most 45 seconds if only the pool's own bookings fill the accounts, and the reset if the provider reports them as used up. One second means that an account may be free in a moment. The five-second inventory hint never applies to partial output or an uncertain settlement, and to a second attempt only when the first account had begun to renew its sign-in. If a provider throttled that second attempt, it is still recorded as throttled. A labelled inventory refusal counts as a failed request with zero usage. It adds no throttle, blocked request or positive usage witness. Health distinguishes missing readings from confirmed limits. Usage still shows measured tokens.

When Access cannot verify a key at the start of a managed inference request or after the body arrives, the caller gets HTTP 503 (`unavailable`) with `Retry-After: 1`. Keep the key and try again after a second. A rejected key still gets HTTP 401 without a retry hint. The WebSocket handshake follows the same rule.

### Team request fields

Claude Code can POST to `/v1/messages?beta=true`. Gateway treats this exact spelling as `/v1/messages`. The provider adapter chooses its own beta options. The caller’s query and `anthropic-beta` header stay local.

Claude Code names its conversation in `X-Claude-Code-Session-Id` and a subagent also in `X-Claude-Code-Agent-Id`. Gateway uses both to prefer the account that last served the conversation on that model, so the provider can reuse its cached prompt. A resumed session keeps its ID and so its preference. Each subagent has a preference of its own. The preference ends five minutes after the last completed or cut-off turn unless `POOL_PIN_MS` says otherwise. It never holds a turn on an account that is switched off, resting after a refusal, at its stream limit or unable to cover the turn’s reservation after recent charges. The conversation then moves and prefers the new account. Both headers are optional and stay local. The router stores only a keyed digest, as it does for `prompt_cache_key`.

Team Gateway refuses a top-level `generate: false` before reserving quota or contacting a provider. A POST to `/v1/responses`, `/v1/chat/completions` or `/v1/messages` returns HTTP 400 with `error.code` set to `prepare_unsupported`. A WebSocket `response.create` gets one `error` event with status 400 and the same code. The socket stays open. To generate, skip the warmup and send a separate turn with the full input. Shared accounts cannot continue from a `previous_response_id`. Use HTTP for Codex as the pool profiles do. On WebSocket, an otherwise valid turn with a `previous_response_id` gets a `previous_response_not_found` error so Codex can resend the full history.

Omit `generate` or set it to `true` for ordinary generation. A non-boolean value gives `invalid_request`. If the top-level `generate` key appears more than once, the last value wins.

Team Gateway cannot guarantee a summary-only response. On the same three POST routes and WebSocket `response.create`, a non-null top-level `compaction` gets status 400 with `compaction_unsupported` before Gateway reserves quota or contacts a provider. The socket stays open. The last top-level value wins, and `null` means absent. A nested `compaction` in message history or a tool definition does not select this operation. Removing the field asks for ordinary generation.

Other unsupported selections get the same pre-admission 400 with the field name followed by `_unsupported`, for example `n_unsupported`. Only one error is returned per turn. Gateway refuses references to earlier requests, uploaded files and stored prompts before dispatch. A name such as `session_id` can still appear in a client tool’s argument schema, a tool input, a structured output schema or metadata that Gateway discards.

Tools must run on the client. This applies to top-level declarations, namespaces, `additional_tools` items and tools returned by search. Responses requests must set `execution` to `"client"` on each `tool_search`, `tool_search_call` and `tool_search_output`. Gateway refuses hosted tools such as web search, including web search calls in the supplied history.

| Request | Team behavior |
| --- | --- |
| Choice count and output | One text choice. Gateway refuses other counts in `n`, `candidateCount` or `candidate_count`, active settings in `generationConfig` or `generation_config` beyond a count of one, non-text `modalities`, `audio` settings and legacy `output_format`. |
| Tools | Gateway refuses nonempty legacy `functions`, forced `function_call`, `web_search_options` (even `{}` requests search), `max_tool_calls` and `max_reasoning_tokens`. Legacy `none` and `auto` without declarations are ignored. Use `tool_choice` to constrain modern `tools`. |
| State and streaming | Send the full conversation. Gateway ignores `thread` creation and refuses continuation, other active thread references, `container` and `stream_id`. WebSocket turns always stream and refuse explicit `stream: false`. Streaming Chat requests usage even when explicitly disabled, so an extra usage chunk can arrive. Gateway drops the caller's `include_obfuscation` choice. |
| Policy | Gateway refuses `inference_geo`, `storage_routing`, `request_country`, `billing_policy`, `fallback_credit_token`, `fallbacks`, `moderation` and `prompt_cache_retention` selections. A null `request_country` explicitly disallows inferring a country and is refused too. |

**Shared-account defaults.** The pool chooses the processing tier and speed. It ignores `service_tier` and `speed`, including client presets. A caller's access programme (`access_programs`) is never transferred to a shared account. The shared subscription's own standing applies. Gateway omits all `context_management` edits. The pool gives no guarantee about caller-specified retention, summarising, pausing or clearing. Do not rely on caller-provided `safeguards` or `diagnostics` being applied.

Gateway forces `store: false` on Responses and Chat, even when omitted. It refuses `store: true` and `background: true`. This limits later retrieval through the API and makes no promise about provider data retention. Foreground requests ignore `background_options`. Gateway ignores `prediction`, `image` options and `prompt_cache_options` including requested cache lifetimes. A valid `prompt_cache_key` can influence local account affinity. The raw key, `client_metadata`, `metadata`, `event_id`, `user` and `safety_identifier` stay out of the shared provider body. Do not rely on their echo, correlation or attribution.

Unknown top-level fields are omitted for compatibility. See the [field policy](src/team/request-fields.ts) and [client inventories](tests/team-client-fields.ts). A field sent to the credential proxy still depends on the destination provider and its translator.

**Refusal counts.** Compare `pools.fieldRefusals` on successive private `pools::status` wide events for the same writer. Each named 400 written to HTTP or WebSocket increments one field, including `generate` and `compaction`. Counts saturate at 65,535 per field and reset with the writer. Only nonzero counts appear. The snapshot excludes values, unknown field names, generic errors and authorization failures. It never appears in the status reply or readiness checks.

**Too much from one person.** The writer has 128 places for requests that wait for an account. One person can hold at most twice as many as are free, and the last 16 are only for people who have nothing waiting yet. So one person alone can have 75 waiting, and however many some of them send, up to 16 others still get their first request in. A request beyond that gets `429 rate_limited` with `Retry-After: 5`, on a WebSocket as an `error` event with the same wait under `headers`. Its content is let in unread first, up to 8 MB and for at most 30 seconds, because closing on an upload could hide the answer.

The Gateway applies this rule before it connects to the writer, since every connection costs both a check of who is there. It counts by key: it keeps a keyed digest while requests with that key are on their way, and nothing else. A place there is free again once the writer has let the request through, which it says with `102 Processing`, or has answered. Content that takes longer than a second to arrive holds no place meanwhile. The writer applies the rule again and counts all keys of one person together. The Gateway tells it with a key's next request how many it refused, in a header that it drops when a caller sends it.

A person at their own limit is answered by the Gateway too, or a program that asks again the moment it is refused would keep the writer busy with refusals alone. The Gateway sees how many requests of a key are under way. Once the writer has refused one because its owner has too many, the Gateway lets the next one of that key in when one of them ends, and answers the others with the writer's `Retry-After`. While others of that key wait, every second place that comes free is held for 50 ms, so that an agent that asks again at once does not always get its own place back. Once a second it asks the writer anyway, since the person may have another key or a higher limit by now, and each request that is let through there is followed by more at once, each time twice as many. A full queue or an account limit never starts this, and a WebSocket is opened all the same: its turns are the writer's to count. A minute after a key's last request nothing is known of it any more. If more agents wait than have a place, whoever asks first gets it, as at the writer. So one of many can wait long: of 60 agents on 24 places, with answers of 5 to 20 seconds and no pause between two requests, over three minutes.

Whoever has as many requests running as Access's `maxConcurrent` allows gets the same answer once their turn comes, with `Retry-After: 1`, since a place is free the moment one of their own answers ends. The writer knows that by itself, without Access or the database, and only for a model this person can use. Not at the door: one of their answers may end while the request waits.

Such a refusal is no usage. It is in no report, no error rate and no alarm, only in `pools.ownRefusals` of the private `pools::status` wide event, which counts since the writer started and names nobody. Which keys it was is in `ownRefusals` of the [private writer report](../../examples/pool-runtime/managed/supervisor.md) on the host. A key that never comes back leaves its last refusals by the Gateway uncounted. Each made-up key has a share of its own, so this rule does not stop somebody who sends a different one each time: Access refuses those. It does not limit connections either: the Gateway takes 512 at once, and whoever keeps them all busy, for example with 600 uploads that arrive slowly, keeps others out until those end.

### Which refusals count as blocked demand

Refused requests are written to the usage records together, up to 64 at once, about a second later. They count in the quarter in which they happened, and its seal waits for them. A refusal can never end the writer, whatever happens to its record. See [the outbox](src/team/outbox.md).

Ledger counts only the final attempt of a request. If another account serves it, the earlier refusal contributes no blocked demand. A provider throttle still counts as a throttle on that attempt.

| How the request ends | Recorded outcome | Blocked demand |
| --- | --- | --- |
| No verified attribution or no committed admission or refusal | No turn | No |
| One person has too many requests waiting, or as many running as `maxConcurrent` allows | No turn, only [counted](#team-request-fields) | No |
| Gateway queue full or timed out | Failed, zero usage | No |
| Before sending, a pause, stop, cancellation, failed verification, model change, stale inventory or failed hold check prevents dispatch | Failed, zero usage | No |
| Account quota, provider cooldown or full account stream slots prevent dispatch | Denied, zero usage | Yes |
| Sidecar confirms a quota refusal before sending | Denied, zero usage | Yes |
| Sidecar says that the request never left it | Failed, zero usage | No |
| Provider returns HTTP 429 | Throttled | Yes |
| Other provider failure, interrupted stream or uncertain send | Failed or interrupted, with measured usage when known | No |

One exception: a request that left an account because it began to renew its sign-in, or because the sidecar refused before sending, ends as failed with zero usage, not as denied, when the other account has no quota or stream slot left for it. The first account is back in a moment, so nobody ran out. A 429 from the other account's provider is still recorded as throttled.

A committed admission starts as interrupted. If settlement cannot commit, recovery keeps the last committed outcome. A retry changes the earlier refusal to a nonfinal attempt only when the next admission commits. Older records remain readable. An old denial does not say whether quota or an outage caused it.

### Stream continuity

With database pause tolerance enabled, an open stream holds output while its periodic key check is pending. If Access is unavailable, the writer waits for a new confirmed heartbeat and repeats only that read, once. A rejection, a second outage or expiry of the writer’s freshness window closes the stream without releasing held output. The writer never replays a model request to check a key.

A database pause can start and end while the final dispatch check is running, so the writer is fresh again by the time it would send. An ordinary request then repeats that check once, for the same reservation: Access, the lease, the inventory and the hold, with no new selection. A pause still open when the check ends is waited out first and does not use up the repeat. A caller Access now refuses, or a reading that no longer qualifies, is refused before anything is sent. A second pause during the repeated check, or one that ends before the socket write, refuses the attempt with HTTP 503 as never dispatched, so nothing is charged. A last-resort request keeps its stricter rule: any completed pause since its first wait refuses it.

The sidecar decides last, on every quota reading it has completed, and can find a limit used up after the writer checked it. It then answers `503` with `X-Pool-Refusal: quota` before any provider byte. The writer releases the hold without a charge, rests that account for the sidecar's `Retry-After` and tries one other account. If no other account can take the request, the caller gets HTTP 503 (`unavailable`) with that `Retry-After`. Usage records the attempt as denied, not as a provider throttle. If the request had left another account because that one began to renew its sign-in, the caller gets `inventory_unavailable` with five seconds instead, and usage records a failed attempt. A `503` without that header, or the one below, stays uncertain and keeps the estimate charged. A matched release needs no upgrade order. If you run the pieces separately, upgrade the writer before the sidecar.

When a provider throttles a request, the account rests for the provider's `Retry-After`. If the sidecar adds `X-Pool-Rests: family`, only the week of the request's Claude family is used up. The caller still gets the `429` with the time until that week ends, but the account rests for one second only. After that its reading leaves that family out, and the others can use the account. The sidecar's README says [when it adds the header](../../examples/cliproxy/README.md#a-refusal-for-one-familys-week).

The sidecar can also refuse for another reason before the request leaves, for example because the writer cannot confirm the account's record while its database restarts. It then answers `503` with `X-Pool-Unsent: 1`. The writer releases the hold without a charge and tries one other account. The first account does not rest, since the refusal says nothing against it, and a conversation stays with it. If no other account can take the request, the caller gets HTTP 503 (`unavailable`) with a `Retry-After` of one second. If the other account's provider throttles the request, the caller gets its `429`, also with one second, since the first account is back sooner. A last-resort request is released and not moved. Where a route takes connections and stays silent, each attempt waits 12 seconds, so a caller waits up to 24 seconds instead of 12. That lasts less than a minute, until the accounts' readings run out and the inventory leaves them out. Once a connection to the provider was ready for the request, the sidecar never sets the header: such a request counts as sent. A writer or sidecar that does not know the header behaves as before, in either order of upgrade.

If the writer can still run when it loses the lease or reaches its freshness deadline, it aborts the upstream request and closes the client stream without a terminal event. The takeover test verifies that both sockets close before the database lease expires. The next writer can then acquire the lease, recover the unsettled turn and swap the account.

A frozen writer cannot cancel its upstream request. The example proxy has no whole-stream deadline, so a request using the old credential can overlap the next writer's swap. When the old writer resumes past its freshness window, it discards buffered output and sends no more bytes to the client. Recovery records the interrupted turn without replay. Preventing overlap requires the proxy to end active requests when it replaces a credential or to enforce a deadline that the next writer waits out.

The example proxy ends a slot's live requests when the slot's record changes under them, or when its vault socket stops answering the proxy's reads for 15 seconds or refuses them for three minutes. If a connection to the provider was ready, the caller can see `502` before any output or a stream cut off without its final event. Before that, the request goes to another account as one that never left. The packaged release does not expose the slot or the reason for the cut. For the proxy to end a frozen writer’s requests before a successor can swap, keep `POOL_LEASE_MS` minus `POOL_RENEW_MS` above 20 seconds and the drain bound under two minutes. See the proxy guide for the timing assumptions.

A `draining` row can outlive its writer. Check the private journal after recovery for remaining holds. In the packaged release, `drain_abandon_failed` in the private writer snapshot means cleanup failed. It cannot confirm a hold is still present. During recovery, the next writer marks the outcome `abandoned` if there was no prior claim, or `uncertain` if there was one.

A claim that reaches its slot drain deadline returns HTTP 409 with `{"status":"not_rotated","reason":"drain_timeout"}` to the vault client. Nothing was written and the old credential keeps serving. A planned stop that abandons a waiting claim returns HTTP 403 without a retry offer so the proxy leaves live streams alone. A managed commit consumes the claim once. If the commit fails, check the journal before reconciling. Only the standalone gateway can accept a later matching commit after a commit drain timeout in the same generation. The packaged release does not expose the drain refusal reason. An `abandoned` row in the journal can also result from recovery. A quarantined inactive slot prevents startup because retirement cannot be confirmed.

The proxy’s active `POST /capabilities` probe can start a refresh. After a refused drain it reports `not_rotated` only while the old credential still serves with fresh balances. Watch counts that status as connected. While a claim waits on the drain, probes can still report readings from the current credential. The journal keeps the account out of routing until the claim resolves.

Even after a provider finishes, a slow client reading the response can keep the gateway waiting to write. A managed refresh claim gives the account its full drain after reservation. If requests still hold it at timeout, the vault returns a single-use `X-Pool-Final-Retry` ID with the 409. With at most nine minutes left on the credential, the proxy echoes it on the next claim. Only after reserving that same slot again does the gateway interrupt the surviving dispatches from the first drain. The caller gets `502` before output or a broken stream after output. The gateway settles the interruption without replay before the swap can proceed. A replacement writer accepts no prior ID and must run its own drain.

A refresh sends `X-Pool-Operation: refresh` and `X-Pool-Step: claim`, then `X-Pool-Step: commit`. While claimed, the journal holds only a keyed digest of the envelope. A commit without a claim is refused. Pools accepts only the matching commit once, on the same writer. A planned stop blocks new claims, including claims waiting for a slot or triggered by an earlier request. It keeps the lease and vault available for a claim already sent through its commit. The default 90-second drain interrupts outstanding operations at 85 seconds, leaves through second 89 for final maintenance and reserves the last second for release. An outstanding rotation at the cut leaves the lease to expire. A shorter drain can cut off a slow exchange.

The proxy budgets up to 12 seconds for the last usage read after acknowledgment and 45 seconds for exchange and commit together. That gives up to 57 seconds of exposure per renewal, plus any time the claim itself is in flight. A one-hour credential renewed halfway through its lifetime means about 48 renewals a day per account. These are scheduling estimates and client deadlines. The actual provider response time varies.

Before a managed refresh commit reaches the vault, Pools replaces the claim digest in the same journal row with a versioned, keyed fingerprint of the intended sealed replacement. The fingerprint binds the pool, provider, slot, operation ID and original generation. Keep the routing key stable across replacements. The journal holds no copy of the credential. The vault still compares the full claimed record.

If the vault stored the replacement but the writer lost the reply or stopped before recording success, the next writer checks the vault during startup. It checks the proxy's slot declarations, the storage backend and exclusive access, and verifies the exact fingerprint. Under its lease and the route lock it rechecks the journal and grant holds before recording the original operation as applied and clearing the fingerprint. Recovery never sends another exchange or vault write. The readback pass has five seconds in total. A missing or older untagged digest, changed record, unresolved grant or failed check leaves the slot withheld.

A killed writer or proxy, a takeover from a frozen writer or a lost reply can leave a claim without a confirmed replacement. The provider may have invalidated the previous grant before its answer arrived. Following an unclean stop, use the query below once the next writer has recovered. The packaged supervisor leaves Gateway stopped. With a compatible Gateway, you can also check sign-in status for eligible slots. If a renewal remains uncertain after recovery, the writer could not prove the commit. The slot stays out of routing and the proxy reports it as unavailable. Stop the old writers, reconcile the record as described below and sign in again for a lost grant. Never restore an old grant or repeat the exchange by hand.

With managed quota sampling enabled, the sampler checks with the writer once per snapshot. Only the writer reads the journal. It identifies unreconciled uncertain refreshes by configured slot position and a private occurrence alias that survives writer replacement. A hold overrides a cached healthy reading immediately. Without a hold an account that became unusable can still read healthy for up to 120 seconds. If the writer cannot confirm the state, subscription quota is unknown for that capture. A missing answer alone opens no incident. See [Watch](../watch/README.md) for notice delivery and recovery.

To inspect held slots as an operator, read only the slot and phase.

```sql
SELECT account, phase FROM pool_account_audit
WHERE pool = '<pool>' AND reconciled_at IS NULL
  AND (outcome IS NULL OR outcome = 'uncertain');
```

### Reconciling a held slot

**When you hear of it.** If the proxy does not come back for a renewal's second write within three and a half minutes, the running writer marks the account `uncertain`. With quota sampling and a destination configured, Watch reports it at its next check. `pools admin status <account>` then says what to do. While a renewed sign-in waits for the secret store, status says so instead and nothing is reported: do nothing, and do not sign the account out, that would throw the sign-in away.

**An account can still run out although its sign-in is good.** If its own renewal fails three times in a row while other accounts of the provider always fail, it waits its turn behind them, up to half an hour each time. It comes back by itself. Sign out accounts that never renew, then the others do not wait for them.

**For a subscription account, sign it out in the pool, then sign it in again.** The pool keeps running and no other account is affected. The sign-out takes over a `claimed`, `pending` or `uncertain` row, clears the record and refuses anything the interrupted change still sends. This works on the writer that made the claim and on its replacement. Revoke the old sign-in at the provider if its validity is in doubt.

Use the steps below for a service slot or a retirement, or if the sign-out does not complete.

1. Stop every writer for the pool and confirm all have stopped. A live writer may still complete a pending change.
2. For a `claimed` renewal still held after recovery, revoke the credential, reset the record to `empty` and arrange a fresh sign-in. Never replay the refresh. For other phases, inspect the slot's vault record (`pool.<slot>`) with the secrets backend's tools.
   - For retirement, `empty` confirms the change. If an encrypted value remains, the next start can retire it again.
   - For sign-in, refresh or enrolment, revoke the credential with the provider and reset the record to `empty` if its validity is uncertain. Never restore an old credential.
3. Only an operator should release the hold, with all writers stopped. The [managed database setup](../../examples/pool-runtime/managed/database.md) gives the writer ownership of `pool_account_audit`, so it cannot enforce a separate permission for `reconciled_at`. Where a separate owner provisions the table, reserve that column for the reconciliation role.

   ```sql
   UPDATE pool_account_audit
   SET outcome = 'uncertain',
       resolved_at = COALESCE(resolved_at, clock_timestamp()),
       reconciled_at = clock_timestamp()
   WHERE pool = '<pool>' AND account = '<slot>'
     AND phase IN ('pending', 'claimed') AND reconciled_at IS NULL
     AND (outcome IS NULL OR outcome = 'uncertain');
   ```

   Exactly one row should change. If none changes, check the phase. Leave a draining row for the next writer to recover.

4. Restart the writer. A reconciled retirement runs again at startup. A reset slot needs a fresh sign-in or enrolment.

## Grants

A capacity grant changes an account at the provider, so its redemption waits for the account to be idle, as a vault swap does. The attempts live in Watch's `watch_grant_attempts`, beside the route state. A pool has grants when its database holds Watch's grant tables: with every writer stopped, run Watch's `migrateGrantStore` as the table owner, with the route state's schema first on the search path. For an earlier managed grant store, have the owner run [the offline upgrade](../../examples/pool-runtime/managed/database.md#upgrade-an-earlier-grant-store) and then `init` before starting the restricted writer. Keep owner credentials off runtime hosts. A writer that finds the tables runs the migration again under its lease before routing initializes, joins their exclusions to the vault journal's, recovers what an older generation left once routing has initialized, and every five seconds, inside the runtime's `run`, abandons drains past their bound whose waiter stopped. `run` refuses while the lease, ledger or egress is unhealthy, and until it admits again such a drain keeps its account out. A writer whose grant tables are missing, moved out of the route state's schema or behind row security reports not restored. A refusal only the feed raises (the role lost a privilege on `watch_grant_feed`, or an active row has no pool) refuses every admission but leaves readiness as it was. If either the journal or the grant tables cannot answer, every admission refuses. A writer that finds no grant table runs as it did before grants were wired. If any grant table appears while it runs, it refuses every admission for the whole pool until it restarts, so create the grant store before starting the writer, or restart it straight after. Callers then get HTTP 503 `unavailable`, Pools reports `ready: false` with reason `starting`, and the Gateway logs nothing about it. A grant table in any schema other than the route state's, the writer's own temporary schema included, refuses startup: the writer stops before it serves anything, as it does on any other startup failure, and nothing it logs names the table. A table that a test or an earlier setup left in the same database is enough to cause it. Find it by comparing each grant table's schema with the route state's, then drop or move it (or move the route state to its schema) and restart:

```sql
SELECT n.nspname AS schema, c.relname AS name
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relname IN ('gateway_route_state', 'watch_grant_attempts', 'watch_grant_decisions', 'watch_grant_feed')
  AND NOT pg_catalog.pg_is_other_temp_schema(c.relnamespace);
```

A grant drain returns `GrantUnavailable` with reason `swap_open` while the vault journal has a `draining`, `pending` or `claimed` change without an outcome, or an unreconciled `uncertain` outcome, including one from an older writer. Wait for the change to finish or [reconcile the held slot](#reconciling-a-held-slot), then retry. If an older writer left both holds, recovery processes each independently. Stop all writers and follow both reconciliation procedures for any remaining holds before restarting. Resolving one does not release the other.

Startup refuses a partial grant store missing its attempts table. If any pool in the schema has used managed routing or marked the grant feed, startup also refuses a missing journal, even when grants are first enabled at restart. Restore the original tables in the route state's schema before restarting. Never create empty replacements for missing history.

The managed writer already needs SELECT on `watch_grant_attempts` for routing. Its vault reservations use the same permission. The role running a Watch grant drain also needs SELECT on `pool_account_audit` in the route state's schema, including when that role is separate from the router. The journal is mandatory. A missing or misplaced journal fails the routing check (`routing`), and a refused journal read returns `journal_unavailable`. Neither allows an attempt to open.

Each router generation records in `watch_grant_feed` that it reads the table, and a drain refuses until its own generation has. A grant drain waits at most `POOL_DRAIN_MS`, as a vault swap does. Give the writer's role SELECT and UPDATE on `watch_grant_attempts` (recovery and the sweep move rows), SELECT, INSERT and UPDATE on `watch_grant_feed`, and CREATE on the schema as the route state already needs, and keep both tables beside the route state without row security, or the writer does not start or every admission refuses. A drain also counts holds through routing's `liveHolds`, which needs the vault journal (`pool_account_audit`) beside the route state. No redemption is wired yet, so no attempt passes `prepared`.

| Phase | Meaning | Routing | Recovery |
| --- | --- | --- | --- |
| `draining` | Waiting for the last live request on the account. Nothing was sent. | Excluded on every provider | Abandoned. Past its bound (90 seconds by default, two minutes at most) a drain is abandoned by its next step, the next grant execution on the account, or the runtime's sweep (`sweepGrantDrains`). |
| `prepared` | The account was idle when the drain ended. Nothing was sent. | Excluded on every provider | Abandoned. |
| `started` | The one provider call may have been made. | Excluded on every provider | Becomes `uncertain`. Never retried. |
| `pending_reconciliation` | The provider answered. Its state is being checked. | Excluded on every provider | Recovery takes ownership. Until a provider integration can check it, reconcile it manually. |
| `uncertain`, `quarantined` | The outcome is unknown, or the check was inconclusive. | Excluded on every provider | Wait for an operator. |
| `abandoned`, `reconciled`, `not_applied` | Finished. | Eligible | None. |

An uncertain or quarantined attempt keeps its account out of selection on every provider, and keeps another grant from starting on it on any provider, until an operator reconciles it. An active row from before attempts recorded their pool has no owner: it keeps every pool's routing closed until an operator settles it with the steps below, matching on `pool IS NULL`. To inspect held slots, read only the slot and phase.

```sql
SELECT DISTINCT account_id AS slot, state AS phase FROM watch_grant_attempts
WHERE (pool = '<pool>' OR pool IS NULL)
  AND state IN ('draining', 'prepared', 'started', 'pending_reconciliation', 'uncertain', 'quarantined');
```

### Reconciling a held grant

1. Stop every writer for the pool and confirm all have stopped. Leave `draining`, `prepared` and `started` rows with a recorded pool for the next writer's recovery. If a legacy row has no pool, stop all writers sharing the store. Confirm which account it belongs to before changing it. Set an unsent `prepared` row to `abandoned` and change `started` to `uncertain`, matching the specific attempt by `attempt_id` and `pool IS NULL`. Keep both predicates in the update below in place of the pool match. Recovery cannot take ownership of those rows.
2. For each `pending_reconciliation`, `uncertain` or `quarantined` slot, read the attempt's `provider` and check with that provider whether the grant was applied: the account's remaining grants and the balance of the window it refills. Never redeem it again to find out.
3. As the table owner, record what you found. `reconciled` means applied, `not_applied` means the account is unchanged.

   ```sql
   UPDATE watch_grant_attempts
   SET state = 'reconciled', reconciliation = 'applied', quarantine_reason = NULL
   WHERE pool = '<pool>' AND account_id = '<slot>' AND provider = '<provider>'
     AND state IN ('pending_reconciliation', 'uncertain', 'quarantined');
   ```

   Exactly one row should change. Use `state = 'not_applied', reconciliation = 'not_applied'` when the grant was not applied.

4. Check the vault journal for a second hold on the same slot. Resolve it before restarting the writer. If either outcome is still unknown, leave that hold in place.

## Checked quota sampling

For a packaged release, follow the sampling instructions in the managed supervisor guide. For a custom layout, enable `POOL_PROXY_SNAPSHOT=1` on the proxy first. The managed Pools worker starts a sampler when `POOLS_EXPECTED_INVENTORY_FILE` is set. Supply the same `POOL_WATCH_ALIAS_FILE` and database as Watch. See [setup and declaration review](https://github.com/JustYannicc/iii-workers/tree/main/workers/pools#quota-history-and-health). Use the managed PostgreSQL 18 setup to initialize Watch history and run `grant-sampling` after routing starts. Set `POOLS_SAMPLER_DATABASE_URL_FILE` to the private URL file for `pool_sampler` targeting the writer’s database. Reserve one extra connection for sampling and a temporary writer connection to record the sampling mode at startup. Set `POOL_RENEW_MS` to at least 5000. Only `public` may be in the effective user search path for the writer and sampler.

A separate thread starts after recovery, outside request transactions and engine calls. It reads the reviewed topology and checks live policy at second one of each minute. It takes inventory and timestamped capabilities from a single passive `POST /snapshot`, with no active fallback. The read has a 21-second deadline and an 8 MiB limit. This byte budget allows 32 slots with 64 models each at 3 KiB per model plus 2 MiB of margin. It is a transport limit. Check capture times with your own inventory before relying on it. A larger response records unavailable. Routing reads have no new limit. Drain interrupts the observer before the last flush and seal. Replacement starts under its own generation. No missed minute is replayed.

Check for a fresh regular row without an unavailable flag in `watch_readings` each minute. This Gateway build hides team panels. A team-enabled Gateway also shows the providers in Models → Health. The packaged supervisor discards sampler messages. A missing or unavailable row cannot identify the cause. Check declaration dates, inventory agreement, history and schema permissions. Replace the declaration on plan changes. Expired declarations and disagreements record unavailable. After 120 seconds without a successful reading Health loses the provider list. An unconfirmed capture is never retried.

Use one pool per schema. The sampler needs schema usage, SELECT on `gateway_route_state`, `pool_leases`, `watch_alias_scope` and `watch_readings`, permission to lock the lease row (UPDATE on one lease column suffices), and INSERT on `watch_readings`. For the policy lock grant the dedicated sampler role **MAINTAIN** on `gateway_policy_audit` on PostgreSQL 18. Keep audit writes with the router. If the policy lock is refused, the sampler attempts to record an unavailable reading. Verify the lock privilege directly. Pools configures READ COMMITTED and a statement timeout of 750 ms, including failure recording.

Each effective model edit inserts a revision into that audit table in the same transaction as the route update. The sampler holds SHARE on the audit table from the final policy read through commit. It reads policy and reservations from one committed version of the route row without locking it. Requests never write the audit table. A concurrent policy edit can hold the route lock while waiting on the audit table and delay requests behind it. The shared lease lock can also delay renewal or release. The sampler limits each database transaction to three seconds. An intervening revision, even after a model is re-enabled, invalidates the reading. Audit maintenance, including ANALYZE or vacuum, and policy writes can delay the lock. A wait beyond the statement limit records an unavailable reading. Keep lengthy maintenance away from captures.

Watch's two-minute freshness limit and `POOL_MAX_AGE_MS` serve different purposes. Keep the default routing limit of 120000 ms. At capture, every connected balance must still fit that limit on both clocks, including the oldest window. An older balance might need a debit that routing has already discarded. With a fresh connected capability, Pools discards a subscription slot’s windows if any balance is stale or has already reset on either clock and counts it as paid but unhealthy. An already expired metered window fails the router’s inventory check and withholds the whole capture. A slot still awaiting its first observation keeps its zero capability time and no balances. Neither case confirms a disconnect or a recovery. The original checked sampler without per-slot times still withholds the whole tick. A previously successful inventory stays visible only until it reaches two minutes of age. A missing close can leave the level unknown.

Start early in each minute and budget for the snapshot read and database work. The last regular reading strictly after the start of the final minute and at or before the UTC quarter boundary determines the close. A late capture cannot repair it. Keep extra observations separate. Never retry an unconfirmed write.

Stop writers before restore. Restore route state, the complete policy audit, leases and Watch history together and retain the same alias input. Verify the maximum audit revision for the pool (zero for an empty audit) matches the route revision before resuming. Initialize and recover routing under the replacement lease and verify the operator declaration is still valid for that pool. There is no new table or migration.
