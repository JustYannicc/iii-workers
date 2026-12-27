# pool-restore

Compare an isolated PostgreSQL restore with a signed cutoff retained outside the database. This offline library has no database connection, worker, agent functions, signing key, replay mechanism or activation path.

A restored lease may still be live even after the source has stopped. Waiting for expiry cannot recover a later revocation or prove a grant is unused. A new generation can reuse a number from the lost history. A backup can also restore an already acknowledged delivery or lose a new one.

## Managed restore commands

Use these commands for a [managed PostgreSQL 18 installation](../../examples/pool-runtime/managed/database.md) after Pools, Access and Watch have initialized. Run from the root of a trusted checkout with its pinned Node and dependencies, outside every worker. No engine is involved. **A match never opens traffic, releases a hold or authorizes replay.**

### What a match means

A target passes only if its content equals the signed capture, table by table, for the selected scope. The managed check includes which optional tables were absent. The telemetry check compares only the independently configured subset and refuses any lease relation.

Each command reads one read-only, repeatable-read snapshot with a role that cannot write pool data. It checks for other sessions and prepared transactions in that database before and after extraction. Capture and managed checks also require an expired lease. The commands keep signing keys, pins and evidence out of terminal output, logs and working trees. Disable the reader after every command as described below. No restore code runs in the Pools worker.

**The tool cannot prove the pool was stopped.** The fence is the operator’s attestation. The cutoff checks are a tripwire for a wrongly recorded fence time in common cases. They are not exhaustive and do not prove shutdown. Activity after capture is outside the snapshot. Reconciling it is the operator’s separate step, even after a match.

### 1. Establish trust before a backup

Use a dedicated, trusted UTF-8 database per pool with the documented owner names. Establish the database assignment independently on both servers. Check the schema, column definitions, constraints, indexes, views, functions, ownership and runtime grants against the trusted installation. Restore only trusted definitions. Do not execute SQL from an unknown archive. Protect database logs, disable bind parameter and error detail logging and keep shell tracing off.

Use absolute paths in operator-owned private directories (0700) outside every working tree. Keep all ancestors trusted and exclude these files from logs and source control. All inputs are regular, single-link files owned by the operator, mode 0600. Keep the issuer, backup, evidence and latest pin under separate access controls. Set `PRIVATE` to the private input directory, `ISSUER` to a fresh signing directory and `EVIDENCE` to a new absolute evidence filename. Never overwrite an earlier capture. Generate three distinct Ed25519 keys once on the offline issuer, or provision equivalent PKCS#8 DER files. Save the three lowercase SPKI DER hex values in independent trusted configuration.

```sh
umask 077
for name in access telemetry manifest
do
  openssl genpkey -algorithm ED25519 -outform DER -out "$ISSUER/$name.der" || exit 1
  openssl pkey -inform DER -in "$ISSUER/$name.der" -pubout -outform DER -out "$ISSUER/$name.pub" || exit 1
  xxd -p -c 128 "$ISSUER/$name.pub" > "$ISSUER/$name.hex" || exit 1
done
```

Prepare `policy.json` independently on both sides. Replace the placeholders and example values. Use compact UTF-8 JSON with no extra spaces or duplicate fields. Keep this file outside the archive. Each input except evidence is limited to 8 KiB.

```text
{"accessKey":"<access.hex>","telemetryKey":"<telemetry.hex>","manifestKey":"<manifest.hex>","maxAgeMs":3600000,"coverage":{"pool":"example","firstBucket":1767225600000,"intervalDays":181,"restartFrom":1767225600000,"toolWeeks":true}}
```

Use the first tracked UTC quarter in Unix milliseconds and the actual interval retention (30–366 days). Choose a positive maximum age from the fence. Include `"toolWeeks":true` for the five-table projection. Omit it for four tables only when weekly reporting is off and Ledger has no releases. Include `"restartFrom"` in coverage with the first tracked restart quarter only for an active restart protocol. Empty provisioned storage alone establishes no coverage. Never shorten the history to get a match.

The current managed writer starts restart tracking at the next whole UTC quarter. Record that boundary independently as `restartFrom`, including during startup. A pool with complete earlier coverage can match before that boundary if no restart history exists yet. **A brand-new pool with no completed telemetry quarter holds with `coverage_gap`.** Keep the writer running until the first full tracked quarter closes and its seal is recorded. Then stop and fence it before taking a fresh capture. After a takeover, see [Pending opening loss](#pending-opening-loss) before scheduling a capture.

### 2. Fence and prepare the reader

Stop admission and prevent restarts. Drain and stop Pools, Access, Proxy and vault work, Ledger maintenance, Watch, sampling, tool collection, publishers, delivery, grant execution and migrations. Block reconnections, queued retries and delayed writes independently. Verify shutdown and lease expiry against both synchronized clocks. Keep the source fenced and every target isolated until an independent decision. The command checks other database sessions, prepared transactions and the lease. It cannot detect a disconnected writer that can return.

As cluster administrator create the role once on each trusted cluster with `CREATE ROLE pool_restore NOLOGIN;` and provision a separate password through a protected channel. Without a superuser use the login that [created the pool's logins](../../examples/pool-runtime/managed/database.md#1-prepare-the-logins-and-files). Require SCRAM authentication for this role on every connection, with no other authentication method. Give it no memberships, elevated attributes, ownership or extra grants, and grant it to nobody. The one membership PostgreSQL adds by itself is allowed, see [Who may administer the reader](#who-may-administer-the-reader). On each isolated database revoke default PUBLIC database and schema privileges as in setup, including TEMP and CREATE. Fresh databases made from templates need their own database grants. With the role disabled, run [reader.sql](examples/reader.sql) as administrator in the database being read. It grants CONNECT, schema USAGE and SELECT on the installed tables and Access sequence. For example, with an administrator service configured privately, run `psql -X -v ON_ERROR_STOP=1 -f packages/pool-restore/examples/reader.sql`.

Only during each fenced read, run `psql -X -v ON_ERROR_STOP=1 -f packages/pool-restore/examples/enable-reader.sql` as administrator, then disconnect all other sessions. This [temporary login](examples/enable-reader.sql) limits new password connections to ten minutes even if interrupted. The command refuses an unbounded login. Login applies cluster-wide. Restrict connections to the recovery host and the one database. **After each command, even on failure**, run `ALTER ROLE pool_restore NOLOGIN;` from a maintenance database, verify no sessions remain and revoke temporary network access. Neither password expiry nor NOLOGIN ends existing sessions. Terminate any remaining reader sessions before allowing other clients. Without a superuser that takes [the reader's own rights for one transaction](#who-may-administer-the-reader). Never supply these credentials to a worker.

Put the reader's single PostgreSQL URL in `reader.dsn` using the [setup file rules](../../examples/pool-runtime/managed/database.md#1-prepare-the-logins-and-files). Require `sslmode=verify-full` except for local loopback tests. Only after confirming the external fence, record the actual source fence time in Unix milliseconds, the exact database name and the operation in `fence.json`. For each check, attest isolation again using its target database and operation, keeping the original source fence time.

```text
{"database":"managed","fencedAtMs":1767230100000,"isolated":true,"operation":"capture"}
```

#### Who may administer the reader

A superuser creates a role without joining it. Anybody else becomes its member with the ADMIN option, and only a superuser can revoke that. This membership carries neither SET nor INHERIT, so its holder can't act as the reader. They could change that, or reset the reader's password. So the commands accept it only from somebody who also administers the owner of the database and of everything the reader was granted. They can already make themselves those owners, and write.

Every membership of any other form is refused, including one an administrator grants themselves. In another database on the same server the commands see only that the reader was granted something, so there the owner of that database counts. Whatever comes with PostgreSQL is refused there, except for the schema `public`. Grant the reader nothing in other databases. If the server sets `createrole_self_grant`, creating the reader adds a second one. Revoke it as the same login with `REVOKE pool_restore FROM CURRENT_USER;`.

ADMIN alone can't end the reader's sessions. After `ALTER ROLE pool_restore NOLOGIN;` run this as the same login. It prints `t` for each session it ended and leaves no membership behind.

```sql
BEGIN;
GRANT pool_restore TO CURRENT_USER WITH INHERIT TRUE, SET FALSE;
SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity WHERE usename = 'pool_restore';
REVOKE pool_restore FROM CURRENT_USER;
COMMIT;
```

### 3. Capture on the original source

Set these four references in each environment, selecting the correct private inputs and protected evidence path.

```sh
export POOL_DATABASE_URL_FILE="$PRIVATE/reader.dsn"
export POOL_RESTORE_POLICY_FILE="$PRIVATE/policy.json"
export POOL_RESTORE_FENCE_FILE="$PRIVATE/fence.json"
export POOL_RESTORE_EVIDENCE_FILE="$EVIDENCE"
```

Supply signing files only for the source command. Choose a fresh absolute transfer filename in a private directory outside the backup. Both output files must be new.

```sh
POOL_RESTORE_TRANSFER_FILE="$PRIVATE/transfer" \
POOL_RESTORE_ACCESS_FILE="$ISSUER/access.der" \
POOL_RESTORE_TELEMETRY_FILE="$ISSUER/telemetry.der" \
POOL_RESTORE_MANIFEST_FILE="$ISSUER/manifest.der" \
node workers/pools/src/restore/command.ts capture
```

Expect only `captured`. Use a protected file viewer to hand-copy the 64 lowercase hex characters from `transfer` into the independent, rollback-resistant latest record for this pool. Confirm the transfer before relying on the backup, then remove the temporary transfer file. Never print the pin, keys or evidence. No automatic pin service is supplied. If two records conflict or a newer capture might exist, hold. A matching old pin and old evidence can pass together within the age limit. Never derive a pin from evidence, mint one from a target or substitute the hourly issuer's pin.

When the Access directory contains an enrollment checksum, capture and verification check it against all enrollment changes. Older snapshots without a checksum and snapshots marked `unverified` can still match their signed evidence. Restoring one leaves usage unavailable if it contains enrollment rows. A local checksum alone cannot detect a rollback of the whole database.

After checking and restoring an unverified backup, follow the [recovery guide](../../examples/pool-runtime/managed/release.md#6-recover-unverified-enrollment-history) to restart tracking explicitly. Capture and verification bind the latest `enrollment.rebaseline` audit time to the checksum along with the retained rows. Only full days beginning at or after that time contribute to Usage.

Keep the coordinated backup and signed evidence separate. Protect the evidence file as strictly as the backup, with the same retention limits and no longer than the underlying data permits. Commitments can identify low-entropy rows by guessing. They are sensitive. The file contains separately signed Access and telemetry messages and a signed manifest binding both, the trust policy, cutoff and inventory. A managed comparison checks counts and whole rows in a stable order, including routing and policy, grants and feed, Watch history and delivery state, account journal, Ledger evidence and usage storage. The administrator audit, takeover log, tool calendar and collector weeks record absence explicitly until created. Managed collector releases and Ledger receipts must wait until Tuesday 00:00 UTC after the reported week, including the upload grace day. The calendar can point ahead by one week. Watch can schedule a future retry, but it cannot claim that retry before it is due. All three grant tables are required even with redemption off.

### 4. Check a fresh isolated restore

Prepare the empty cluster first, as in [setup](../../examples/pool-runtime/managed/database.md#1-prepare-the-logins-and-files): the pool's logins with their passwords, without a superuser the GRANT to the administrator, and `pool_restore`. Leave out `CREATE DATABASE`. A dump of one database contains none of this. A superuser restores with `pg_restore --exit-on-error --create`. **Without a superuser that leaves tables with the wrong owner and ends with 1,** because a table's new owner needs CREATE in its schema and `pg_restore` grants that last. Restore the database, the schemas and their rights first, then everything else. Set `DUMP` to the absolute path of a dump in PostgreSQL's custom format, `TARGET` to the host of the **empty** cluster and `PRIVATE` to a private directory. Connect as the new cluster's administrator.

```sh
(
set -eu
cd "$PRIVATE"
pg_restore --list --create "$DUMP" > all.list
grep ' - ' all.list > first.list
grep -v ' - ' all.list > rest.list
pg_restore -h "${TARGET:?}" --exit-on-error --create -d postgres -L first.list "$DUMP"
pg_restore -h "${TARGET:?}" --exit-on-error -d managed -L rest.list "$DUMP"
)
```

Both must end with 0. The block never changes a database that is already there. It stops with `database "managed" already exists`. Never leave out `--exit-on-error`: `pg_restore` would then go on in the existing database. If a restore was interrupted or failed, set the broken database aside and run the same block again.

```sh
psql -X -h "${TARGET:?}" -d postgres -v ON_ERROR_STOP=1 -c 'ALTER DATABASE managed RENAME TO managed_set_aside'
```

PostgreSQL refuses this while anybody is connected to the database. Nothing is deleted, so a wrong `TARGET` can be put right by renaming it back. If `managed_set_aside` is there already, choose another name. Drop it only after the check matched.

Restore with the original table owners, Access identity sequence and expired lease intact. Do not run initialization, migration or recovery first. Repeat step 2 on this database with operation `check`. Set the four references above and put the independently retrieved latest ID alone in `latest` under the verifier's private directory.

```sh
export POOL_RESTORE_PIN_FILE="$PRIVATE/latest"
node workers/pools/src/restore/command.ts check
```

Expect `managed evidence_matches`. For an isolated telemetry-only restore use a different fresh database with only the four or five projected tables in public, plus the five restart tables when configured. Preserve the managed table owners. Exclude every relation named `pool_leases`, even an empty table or view in another schema. Repeat the reader and isolation steps with that database, operation `check-telemetry` and the same source policy, evidence and latest ID.

```sh
node workers/pools/src/restore/command.ts check-telemetry
```

Expect `telemetry evidence_matches`. This covers only the telemetry subset. Both checks use one read-only repeatable-read transaction. Exit 0 means the stated operation succeeded. Exit 2 means correct the command name or arguments. Exit 1 prints `hold` and a fixed reason. Any interruption, unexpected output or missing result also means hold.

| Reason | Next action while fenced |
| --- | --- |
| `invalid_private_input`, `invalid_fence_or_clock`, `database_clock` | Check file references, modes, compact JSON, assignment, operation, time synchronization and age. Never refresh an old fence time. |
| `unsafe_reader_or_database` | Read the [failed conditions](#failed-reader-conditions) on the second line. |
| `database_not_isolated` | Read the [isolation counts](#isolation-counts) on the second line. Stop other sessions and independently resolve prepared transactions. |
| `unclassified_schema`, `missing_table`, `missing_identity`, `missing_inventory`, `unexpected_table_or_permissions` | Verify the table and column inventory, owners, sequence, SELECT access and absence of row filtering. Use the verifier for that schema. Restore intact history. |
| `database_read_failed`, `incomplete_read` | Check authentication, locks, database health and extraction size. Each projection is limited to 8 MiB and the transaction to 60 seconds. Discard partial output. |
| `invalid_watch_capture` | Check the Watch writer and verifier versions. Restore the original rows with a verifier that understands their capture format. Never remove a row to pass the cutoff. |
| `invalid_source_or_signer`, `missing_access_history`, `after_cutoff`, `coverage_policy` | Check issuer files, policy audit, populated enrollment, fence and actual tracking history. Investigate later rows or omitted coverage. An opening in the current quarter without its paired loss also trips `after_cutoff`. Never manufacture missing history. |
| `cannot_save_evidence` | Check space, permissions, the 24 MiB evidence limit and a fresh path. Discard both outputs after any failure. |
| `pending_opening_loss` | Capture only. Follow [Pending opening loss](#pending-opening-loss) before trying again. |
| `untrusted_cutoff`, `invalid_snapshot` | Confirm the latest ID, keys, policy, signatures, time, completeness and restart history independently. Recover trusted evidence or keep holding. |
| `missing_or_live_lease`, `live_lease`, `lease_present` | Confirm source shutdown and generation history. Recover the original lease for managed state. Rebuild a telemetry-only copy without leases. |
| `state_mismatch`, `managed_content_changed` | Recheck backup selection and every later change, including grant, lease and journal continuity. Restore again before comparing. |
| `pending_delivery`, `unresolved_delivery`, `expired_pending` | Reconcile the queue against independent receipts. Never automatically retry. |
| `delivery_missing`, `delivery_extra`, `delivery_changed`, `seal_missing`, `seal_extra`, `seal_changed`, `rates_changed`, `coverage_gap` | Reconcile usage, closed quarters, rates and restart losses against authoritative history. |
| `week_missing`, `week_extra`, `week_changed`, `expired_missing`, `retention_due` | Check releases, collection history, receipts and actual pruning records. Time alone proves no deletion or permission to republish. |

#### Failed reader conditions

The second line names every condition that failed, separated by commas, and no login.

| Condition | What to check |
| --- | --- |
| `database` | The database name in `fence.json`, PostgreSQL 18 and UTF8. |
| `login` | The connection uses `pool_restore`, and [enable-reader.sql](examples/enable-reader.sql) ran within the last ten minutes. |
| `attributes` | The reader has no SUPERUSER, CREATEROLE, CREATEDB, REPLICATION or BYPASSRLS. |
| `memberships` | The reader is a member of no role. |
| `holders` | Nobody can use the reader. Only ADMIN as PostgreSQL gives it to the creator, without SET and INHERIT, is [allowed](#who-may-administer-the-reader). |
| `owners` | Matters only if somebody administers the reader, so never for a reader created by a superuser. Whoever administers the reader also administers the owner of the database and of every schema, table, view and sequence the reader was granted, and none of those owners is a superuser. The reader was granted nothing else, such as a function. In every other database where it was granted anything, the same goes for that database's owner. The holder administers these owners directly, not through a group. After a restore, check the owners first. |
| `rights` | The reader owns nothing and can't write or create anywhere. PUBLIC has no TEMP or CREATE on the database and its schemas. |
| `functions` | The reader can run no SECURITY DEFINER function outside PostgreSQL's own schemas. |
| `settings` | The server let the command open a read-only, repeatable-read transaction with row security off. |

#### Pending opening loss

`hold pending_opening_loss` is a normal temporary refusal after a takeover. The writer reserved the quarter it opened in as a loss. Capture wrote no evidence or transfer file. Allow the rest of that 15-minute UTC quarter, then a scheduled pass on the live source after both clocks cross the boundary and all receipts reconcile. There is no guaranteed maximum. Check writer maintenance, the outbox and admission receipts if the hold persists. Waiting on a frozen copy cannot close the loss.

Disable the reader as in step 2. In a separate administrator session on the source, use `psql` to count openings and their matching losses. **Close that session before capture or the command will return `hold database_not_isolated`.**

```sql
SELECT count(*) FILTER (WHERE r.finalized_at IS NULL) AS pending,
       count(*) FILTER (WHERE r.finalized_at IS NOT NULL AND l.bucket IS NOT NULL) AS closed,
       count(*) FILTER (WHERE l.bucket IS NULL) AS unpaired
FROM public.gateway_usage_ranges r
LEFT JOIN public.ledger_usage_losses l
  ON l.generation = r.generation AND l.opening = r.opening
 AND l.bucket = r.first_bucket AND l.bucket = r.through_bucket
WHERE r.opening;
```

Expect one pending and zero unpaired. Keep the fence until separately authorized to resume the source. Check again after the pass. Look for zero pending, zero unpaired and a corresponding increase in closed openings. Investigate missing rows or conflicting counts independently. Counts alone cannot prove completeness. Never edit the cursor, delete history or omit tracking. After closure, drain, stop and fence the source again, then repeat steps 2 and 3 with a fresh capture.

#### Isolation counts

`hold database_not_isolated` adds a second line. It reports the observation that failed, `before` or `after` extraction. A later query can miss a short-lived connection. `sessions` counts all other backends in this database. For `pool_owner`, stop setup or migration work. For `pool_writer`, `pool_access`, `pool_watch`, `pool_ledger`, `pool_tools` or `pool_sampler`, stop the corresponding worker or task and prevent reconnection. `other` includes administrator sessions, tools, other readers and backends without a visible login. Close your own `psql` session and investigate any remaining connections. `prepared` counts prepared transactions separately. Have the administrator resolve each against independent records before retrying.

### 5. Record reconciliation independently

Record the cutoff, database assignment, fence evidence, comparison scope and time, later changes, outstanding holds, receipts and decision in the protected recovery record. Compare external vault records and keys, provider actions, grant decisions and prepared holds, consent and revocations, collector releases, Watch publication and delivery confirmations separately. The check detects missing grants or a lost or changed lease relative to the source. It cannot establish that generation numbers were never reused before capture or that an unchanged prepared grant is safe. The command checks recorded event times, including grant decisions and journal transitions. It cannot date an untimestamped edit or distinguish a backdated event. The [column inventory](../../workers/pools/src/restore/layout.ts) and [time rules](../../workers/pools/src/restore/cutoff.ts) cover this revision. PostgreSQL cannot describe the shape of application JSON. Check the producer versions before capture. Hold on unknown formats or a changed nested field until its semantics have been reviewed. Reconcile embedded publication signatures with the original issuer and latest hourly pin. Check provider refill schedules, price inputs, externally assigned thread identifiers and dates in human text against their original records. They cannot establish when the row committed. Check sequence and generation continuity against independent history. A saved result says nothing about subsequent database changes. Repeat the check after a new restore. Keep activation and any new generation under separate authorization.

For the disposable synthetic drill, set `MANAGED_PG_BIN` to an absolute native PostgreSQL 18 bin directory and run `node workers/pools/tests/restore-postgres.ts` as a non-root user. It starts and removes a local cluster and uses fresh template copies. It does not test an archive transport or deployment.

## Trust boundary

1. Stop admission, writers and delivery. Independently fence the source, including old tasks and delayed writes. Keep the target isolated throughout verification.
2. Use a trusted coordinator to assign a unique cutoff ID after fencing. Keep the latest ID, scope, authorized public key per domain and age policy in rollback-resistant storage outside the backups. Use a fresh 32-byte random cutoff ID in lowercase hex. For Access, pin the scope with `accessScope(configuredPool)` using the independently configured pool name. Use a separate issuer key for each security boundary. Never reuse an ID for a different state.
3. Capture a complete source snapshot while the fence holds. Have the authorized issuer sign the exact UTF-8 bytes returned by the domain's message builder with Ed25519. Retain the message and lowercase hex signature separately. The source signing process must validate the fence and capture. The verifier cannot establish either from a database.
4. On the isolated target, load the latest trusted pins independently. Supply the current time from a trusted clock and a positive maximum age in milliseconds since fencing. If the trusted cutoff, time, fence, source state or complete extraction is unavailable, keep the restore on hold. Never issue a new cutoff from the restored copy.

The issuer public key is the lowercase hex encoding of its Ed25519 SPKI DER. `pool-restore` exports `cutoffMessage` and `openCutoff` for domain readers. The versioned envelope binds the domain, scope, cutoff ID, fence time, capture time and protected payload. Object keys sort by UTF-16 code units, arrays retain order, strings use JSON escaping and numbers must be safe integers. Noncanonical messages, duplicate fields, unknown versions, invalid signatures, future captures and expired cutoffs fail closed. A reader must validate the payload before using it. Do not log messages, extracts, keys, row identifiers or database errors.

## Access

[The extraction example](examples/access.sql) reads one directory and one pool in a repeatable-read, read-only transaction. Use trusted schema names for the psql variables `access_schema`, `lease_schema` and `events_schema`. Point them at the authoritative base tables. Use a recovery role with complete visibility and capture the single JSON result in protected memory. Disable startup files, stop on SQL errors and discard any partial result. Never send this output to a terminal or logs.

Use the same query on both sides. Independent table counts detect partial extraction, and the query refuses row security filtering. The full directory document, policy fingerprint, issuer, audit rows and identity sequence, enrollment history, lease and shared administrative outbox contribute to one SHA-256 commitment. Preserve the directory text byte for byte. The query requires a populated audit and enrollment history. Audit sequence gaps from rolled-back transactions are allowed. Timestamps use epoch milliseconds except fields ending in `Us`, which use microseconds. Use a single trusted extractor and plain JSON values. Reject lossy conversions. Bound the size of inputs before loading them into memory.

```ts
import { accessMessage, verifyAccess } from "pool-restore/access";

// On the fenced source, pass this protected message to the external signer.
const message = accessMessage(cutoff, source.snapshot);

// On the isolated restore, compare against the independently retained evidence.
const result = verifyAccess(
  trust,
  evidence,
  restored.snapshot,
  restored.databaseTimeMs
);
```

`hold` carries only a fixed reason. Check both the trusted clock and the database clock for lease expiry. Any pending delivery, including one with no recorded attempt, requires independent reconciliation. An empty outbox does not prove downstream receipt. A missing tools grant cannot establish from the database alone whether it was consumed or expired.

**`evidence_matches` only describes the compared state.** Keep services stopped. Current consent, revocations since the cutoff, role grants and schema ownership, downstream receipts, fresh task identity and explicit recovery clearance require separate checks. Never automatically retry a delivery, replay a change or enable a restored service from this result.

Run `pnpm --filter pool-restore test` for the signature, completeness, lease and replay cases.

## Verifying telemetry offline

Use `pool-restore/telemetry` before starting any writer. A match describes only the independently pinned source cutoff. It grants no authority to start a service, repeat a request or infer a charge. Missing evidence, including an unavailable or partial extraction, means hold.

1. Fence all writers and retain that fence externally. Pin the unique latest cutoff, issuer public key, time limit, first tracked UTC quarter in Unix milliseconds and interval retention in days (30 to 366) outside the backup. Derive the scope with `telemetryScope(configuredPool)` from the trusted pool assignment. The usage tables contain no pool identity. A trusted coordinator must establish which database belongs to the configured pool before signing or comparing it. Never obtain the pins from the restored database.
2. Read the complete usage tables in one repeatable-read, read-only transaction with a trusted reader. The [PostgreSQL example](examples/telemetry.sql) assumes a restricted role with access to the four named tables. For released tool reports use the five-table query below. Supply trusted schema names as psql variables `gateway_schema` and `usage_schema`. Check the schema, column types, server version, row visibility and expected table owners independently. Require `readOnly: true` and check the independent counts against the extracted commitments. Use the same extraction on both sides. Stop for an error or an incomplete result. Do not enable triggers or restore executable definitions from untrusted input.
3. Pass the source projection to `telemetryMessage(cutoff, coverage, telemetry)` with `coverage = { pool: configuredPool, firstBucket, intervalDays }`. Sign its exact UTF-8 bytes outside the library. Protect the signed message as sensitive data, separately from the archive. It contains linkable commitments. Never print it or keep receipt evidence past the underlying retention window.
4. Restore to a fresh isolated database without a writer lease. Verify the table allowlist separately. Read every required table before running any recovery or maintenance. Any relation named `pool_leases`, even an empty one, holds this telemetry-only restore. Pass `verifyTelemetry(trust, evidence, coverage, { leasePresent, telemetry })` the trusted pins, protected evidence and restored read. Only the result may leave the verifier. It has either `status: "evidence_matches"` or `status: "hold"` and a list of fixed reasons.

The projection includes both in-flight and recorded deliveries ordered by the SHA-256 digest of the UUID bytes, all seals ordered by bucket and all pricing versions ordered by retrieval time. Each row commits to every column using SHA-256 over the UTF-8 PostgreSQL JSONB text. This covers the optional `poolDaySafe` flag because the final quarter’s certificate is part of the seal row. Repeated keys, unstable ordering, unknown fields and future timestamps hold. Every closed quarter in the retained coverage window needs a seal, even when idle. The partial quarter is outside this coverage claim. The issuer must prove that the source read was complete before signing. The verifier cannot detect rows a trusted reader omitted from both reads.

An outbox row always holds, even when both snapshots contain it. An expired pending delivery may never have reached the ledger. Missing records beyond retention are eligible for expiry. Their absence cannot prove that a sweep ran. Receipts expire strictly after 30 days from the bucket start. Aggregate seals follow the pinned interval retention. The last price snapshot preceding that window remains necessary. The verifier deletes nothing. A dump needs its own retention and access controls.

### Released tool reports

When Ledger stores weekly tool reports, pin `toolWeeks: true` in the independent `coverage` supplied to both functions. Run [the five-table query](examples/telemetry-with-tools.sql) on both sides with read access to `ledger_tool_weeks` in the usage schema. Fence publication and pruning along with all other writers. Never select the query by looking for a table in the restore. If the table or its evidence is unavailable, hold recovery. A four-table cutoff cannot cover a five-table restore.

The signed telemetry includes `toolWeeks` with an independent count and rows ordered by UTC Monday. The row digest covers the whole database row, including the exact payload text and insertion time. The projection contains no report text. Each release must belong to a completed week containing or following the first tracked quarter, recorded no earlier than the following Monday at 00:00 UTC and no later than the fence. Unpublished weeks need no row. An empty table still requires an explicit zero count and empty list.

A missing release holds as `week_missing` through 181 days after the end of its UTC week, independently of `intervalDays`. After that instant it holds as `expired_missing` for operator review. Elapsed time alone cannot establish that a sweep deleted the row. Changed and extra rows always hold. A match cannot establish whether the collector ever published a row missing from both reads. Restoring an older database must never authorize republishing a historical report.

### Writer restarts

The offline verifier supports a separate version 2 cutoff for databases that track writer restarts. The verifier creates no tables. Use the original format only for a writer without restart tracking. Once enabled, independently pin `coverage.restartFrom` to the first whole UTC quarter tracked by that writer, in Unix milliseconds. Keep `firstBucket` at the original coverage start. Pin `toolWeeks` independently as above. The hourly reader requires its own version 1 evidence.

On both sides, insert [the restart query](examples/restart.sql) immediately **before** the final `COMMIT` in the selected telemetry query. Run the combined script as one read-only transaction. The recovery role needs complete read access to `gateway_usage_writer`, `gateway_usage_progress`, `gateway_usage_ranges` and `gateway_usage_admissions` in the gateway schema and `ledger_usage_losses` in the usage schema. Protect both results. Pass the second result's `restart` object as the fourth argument to `telemetryMessage` and alongside `telemetry` and `leasePresent` in the restored snapshot. A missing table, partial read, unknown start or older cutoff holds recovery. Never fall back to version 1.

A match requires the same writer, cursor, takeover ranges, losses and admission commitments. The cursor must equal the open quarter at the fence, except at startup when both positions equal the next boundary and there are no ranges, losses or admissions. Each retained quarter in a range needs a finalized loss in that generation and no seal. Only those losses can explain gaps. A loss says nothing about usage or inactivity. The range has one finalization time. It must fall at or after the last quarter closes, no later than the fence and within 30 days of the first quarter’s start, even when a sweep has removed earlier quarters. A pending range holds even when copied intact. Earlier quarters still require real seals. Keep losses as long as seals, and each inclusive range through expiry of its last quarter. Admission keys follow the 30-day receipt retention and must match the recorded deliveries since the protocol started. A sweep must remove both sides together. Keep the writer and cursor across sweeps.

A takeover can reserve two consecutive ranges in one generation. The first covers already closed quarters (`opening = false`). The second covers only the quarter open at takeover (`opening = true`). A new request can keep that last quarter pending without delaying the earlier range. A closed prefix always needs its opening slot. An opening slot can stand alone when there was no closed tail or the tail has expired. Each loss row must match both parts of the range key. Older signed projections with a single unmarked range per generation still verify under their original policy. An older verifier holds a split capture. Use the current query and verifier together.
