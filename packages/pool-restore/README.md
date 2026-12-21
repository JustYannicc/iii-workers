# pool-restore

Compare an isolated PostgreSQL restore with a signed cutoff retained outside the database. This offline library has no database connection, worker, agent functions, signing key, replay mechanism or activation path.

A restored lease may still be live even after the source has stopped. Waiting for expiry cannot recover a later revocation or prove a grant is unused. A new generation can reuse a number from the lost history. A backup can also restore an already acknowledged delivery or lose a new one.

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

The offline verifier supports a separate version 2 cutoff for databases that track writer restarts. The verifier creates no tables. Keep the original cutoff format until a writer implements this protocol. Once enabled, independently pin `coverage.restartFrom` to the first whole UTC quarter tracked by that writer, in Unix milliseconds. Keep `firstBucket` at the original coverage start. Pin `toolWeeks` independently as above. The hourly reader requires its own version 1 evidence.

On both sides, insert [the restart query](examples/restart.sql) immediately **before** the final `COMMIT` in the selected telemetry query. Run the combined script as one read-only transaction. The recovery role needs complete read access to `gateway_usage_writer`, `gateway_usage_progress`, `gateway_usage_ranges` and `gateway_usage_admissions` in the gateway schema and `ledger_usage_losses` in the usage schema. Protect both results. Pass the second result's `restart` object as the fourth argument to `telemetryMessage` and alongside `telemetry` and `leasePresent` in the restored snapshot. A missing table, partial read, unknown start or older cutoff holds recovery. Never fall back to version 1.

A match requires the same writer, cursor, takeover ranges, losses and admission commitments. The cursor must reach the open quarter at the fence. Each retained quarter in a range needs a finalized loss in that generation and no seal. Only those losses can explain gaps. A loss says nothing about usage or inactivity. The range has one finalization time. It must fall after the last quarter closes and no later than 30 days from the first quarter’s start, even when a sweep has removed earlier quarters. A pending range holds even when copied intact. Earlier quarters still require real seals. Keep losses as long as seals, and each inclusive range through expiry of its last quarter. Admission keys follow the 30-day receipt retention and must match the recorded deliveries since the protocol started. A sweep must remove both sides together. Keep the writer and cursor across sweeps.

A takeover can reserve two consecutive ranges in one generation. The first covers already closed quarters (`opening = false`). The second covers only the quarter open at takeover (`opening = true`). A new request can keep that last quarter pending without delaying the earlier range. A closed prefix always needs its opening slot. An opening slot can stand alone when there was no closed tail or the tail has expired. Each loss row must match both parts of the range key. Older signed projections with a single unmarked range per generation still verify under their original policy. An older verifier holds a split capture. Use the current query and verifier together.
