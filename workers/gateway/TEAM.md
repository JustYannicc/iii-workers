# Managed team vault

## Vault

The managed worker journals every account change before sending it to the vault. On an existing journal, run the first startup as the table owner to add the phase, digest and abandoned outcome. Give the worker exclusive access to each configured record. A change takes the slot out of selection while existing turns finish. The journal keeps the phase separate from the outcome.

| Journal state | Meaning | Recovery |
| --- | --- | --- |
| `draining`, no outcome | The writer is waiting for the last hold. No swap has been sent. | On timeout the writer restores any prior claim, otherwise it abandons the change. A replacement treats a prior claim as uncertain. |
| `abandoned`, `abandoned` | The credential is unchanged. The slot is eligible for selection again. | Check the credential's expiry before retrying. |
| `pending`, no outcome | The slot was idle. The swap may already have reached the vault. | Wait for the writer. A replacement marks the result uncertain. |
| `claimed` | The refresh claim was applied. The provider may already have consumed the previous refresh token. | Only a matching commit in this generation with no live holds skips the drain. A restart marks the claim uncertain and keeps the slot excluded. |
| `pending`, `uncertain` | The writer could not confirm the result. | Reconcile the slot before using it again. |

A drain that gives up returns HTTP 409 with `{"status":"not_rotated","reason":"drain_timeout"}` to the vault client. On a claim, nothing was written and the old credential keeps serving. On a commit, the claim stays and the slot stays excluded: a later matching commit in this generation can finish it, and after a restart it needs reconciliation. The journal's `abandoned` rows show each claim that gave up; how the proxy reports the slot meanwhile is the proxy's own behaviour, described in its README. A quarantined inactive slot prevents startup because retirement cannot be confirmed.

The proxy's `POST /capabilities` reports a slot whose last refresh claim gave up as `not_rotated` while its old credential serves; a slot that stays `not_rotated` keeps timing out its drains and becomes `unavailable` once the old credential is within a minute of expiry. Watch's team status counts it as connected on purpose, so read the status from the proxy; each refused retry claim still shows there as unavailable for the whole drain bound, once per backoff.

A refresh sends `X-Pool-Operation: refresh` and `X-Pool-Step: claim`, then `X-Pool-Step: commit`. While claimed, the journal holds only a keyed digest of the envelope. A commit without a claim is refused. A commit with a mismatched digest drains again and keeps the prior claim excluded if it times out. To inspect held slots as an operator, read only the slot and phase.

```sql
SELECT account, phase FROM pool_account_audit
WHERE pool = '<pool>' AND reconciled_at IS NULL
  AND (outcome IS NULL OR outcome = 'uncertain');
```

### Reconciling a held slot

1. Stop every writer for the pool and confirm all have stopped. A live writer may still complete a pending change.
2. For `claimed`, revoke the credential, reset the record to `empty` and arrange a fresh sign-in. Never replay the refresh. For other phases, inspect the slot's vault record (`pool.<slot>`) with the secrets backend's tools.
   - For retirement, `empty` confirms the change. If an encrypted value remains, the next start can retire it again.
   - For sign-in, refresh or enrolment, revoke the credential with the provider and reset the record to `empty` if its validity is uncertain. Never restore an old credential.
3. Use the reconciliation role to release the hold. Keep permission to set `reconciled_at` away from the worker role.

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
