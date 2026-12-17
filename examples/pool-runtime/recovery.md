# Recovering a private gateway

A task can replace a process. It cannot decide whether a database or vault has gone backwards. Keep the recovery decision, evidence and controls outside the systems being recovered.

## Choose the recovery path

- **Planned replacement on the same writer.** Close admission, let active responses finish within the drain budget and confirm that the old task stopped. Check the private usage outbox and uncertain account changes. Fence the previous vault writer before allowing another. Keep the authoritative vault metadata paired with its matching master key and backend. Attach it only after fencing the old writer. Start with fresh task-local socket and state volumes, owner ID, proxy authentication key and signing key. Verify a new generation, rejection of the old owner, reconciliation of interrupted reservations and health of every required dependency before admitting traffic.
- **Database failover with continuity.** Require independent confirmation that the old primary cannot accept writes and that every acknowledged commit survived on the promoted writer. End stale connections. Check the vault writer separately. If continuity is proven, use the replacement checks. A stable endpoint, a higher generation number or a successful database query cannot establish continuity.
- **Backup restore or uncertain continuity.** Keep the restored writer disconnected from the service. Follow the isolation and reconciliation steps below. Never point an automatic reconnect, service discovery name, failover target or task startup at a restored snapshot.

## Isolate before opening a backup

1. Stop admission and all writers. Disable automatic restarts, scaling, scheduled work and retries. Block backend changes and outbound delivery, including grant execution. Record the last completed requests and any operations with unknown outcomes. Fence the old writer and task using infrastructure controls independent of the database. Terminate existing connections and prevent reconnects. Verify the blocks from the application network.
2. Restore into a separate network and database endpoint with no route from the service. Keep application logins disabled and block outbound access to the provider, vault, notification and delivery endpoints. Isolate restored vault metadata from the live store. Never start the task to inspect the restore. Startup can acquire a lease, rotate a record, retire a slot or drain an outbox before readiness succeeds.
3. Permit only an isolated verifier to read a consistent snapshot using a restricted role. Check schema, ownership, search paths, grants and the complete set of expected relations against an independently trusted inventory. Check the actual backing relations of views. Incomplete visibility, filtering or missing tables invalidate the result. Keep raw rows, signed evidence, backend references and fingerprints out of logs and reports.
4. Verify the old writer remains fenced. A copied lease may still pass ownership checks. Wait for its expiry against trusted time and database time. Reject live copies and any later attempt to reuse the previous owner. Sequence numbers may repeat across restores. Expiry alone establishes no data freshness.

## Reconcile against independent evidence

Keep the latest authorized cutoff for each scope outside the backup, together with the trusted issuer key for each domain. Pin the expected scope, cutoff ID, trusted current time and maximum age from that independent source. Validate signatures, domain, coverage and freshness from the time writers were fenced. A valid signature on an older cutoff is insufficient. Account for every change between the captured cutoff and the outage with independent evidence. Hold if the latest cutoff, any required evidence or the interval since capture cannot be verified.

| Area | Required checks before clearance |
| --- | --- |
| Access | Compare enrollment, deactivation, key revocation, sessions, children, device exchanges and spent grants against authoritative history. Confirm revoked or consumed credentials remain unusable. Resolve losses through an independently authorized process before rechecking. |
| Usage and routing | Reconcile reservations, attempts, final status, delivery IDs, deduplication records, spend limits, prices and coverage intervals. Match each outbox entry against its delivery receipt. Mark lost or expired usage as a gap. Never infer zero usage from an empty queue or retry a possibly billed call. |
| Administration and delivery | Compare private audit records, policy revisions and pending, claimed and acknowledged deliveries against independent receipts. A delivered change can reappear as pending, and a pending change can disappear. Resolve every ambiguity before allowing replay. Task-local search cannot reconstruct history. |
| Vault and grants | Match the metadata, master key, stable envelope key and backend items at the same cutoff. Verify each required record's backend and exact consumer set, including inactive activation records. Check rotations, unresolved intents and grant execution with the authoritative service under separate operator control. Keep applications isolated. Never repair by recreating slots, reopening grants or repeating an uncertain operation. |

## Release is a separate decision

A matching evidence report answers only the comparison it covers. Require an authorized operator to record the chosen writer, independent evidence, reconciled outcomes and clearance outside the restored systems. Keep the old writer fenced. If any comparison fails or a required operation remains uncertain, retain isolation and use a more recent trusted recovery point or separately authorized remediation. Repeat verification after any repair.

Only after clearance, allow one fresh task to connect to the chosen writer. Keep client ingress closed while checking the new generation, stale owner refusal, vault resolution and decryption, revoked credentials, delivery reconciliation, health signals and verified exit. Open admission separately. If a check fails, isolate again and investigate. Never switch traffic back to a stale writer automatically.
