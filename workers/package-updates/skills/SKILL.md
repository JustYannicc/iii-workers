---
name: package-updates
description: Read recent updater outcomes for a briefing or explain pending package versions.
---

# package-updates

The updater writes its latest report and recent activity to iii state. Read the report for pending releases and history for recorded installations.

## When to Use

- Summarize what the updater applied, skipped or rolled back in a time window.
- Explain why a release is still pending.

## Boundaries

- The bundled permissions grant agents status access only. If history access is denied, report that limitation.
- Only `outcome: applied` lists installed changes. A report, a proposed version or an event name alone cannot establish that an installation succeeded.
- History can have gaps. Say when coverage is partial or unknown. Empty history and `HistoryUnavailable` leave the result unknown.
- Give the report time. A null report is unavailable and a missing version can indicate a failed lookup.
- This worker cannot change policy or install a release.

## Functions

- `package-updates::history` reads recent outcomes from inclusive `from` to exclusive `to` in Unix milliseconds, up to seven days.
- `package-updates::on-changed` is the event for a changed report. Observe it; only this worker calls it.
- `package-updates::status` gives the last check time, a message and the pending versions with reasons. Call with an empty object.

## Observing events

`package-updates::on-changed` is called when the report changed, and once when a new observer arrives. `cause` is `report` or `observer`. It does not say what changed, so read `package-updates::status` again. An observer that was away does not get what it missed.

```ts
worker.registerFunction("notes::on-updates-changed", async () => {
  await refresh(
    await worker.call({ function_id: "package-updates::status", payload: {} })
  );
  return null;
});
worker.observe(
  { function_id: "package-updates::on-changed", capture: [] },
  "notes::on-updates-changed"
);
```
