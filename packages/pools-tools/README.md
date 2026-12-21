# Weekly MCP counters

Optional counters for completed MCP calls. The hook reads a client event on stdin. Only a week, a catalog pair, a call count and any reported failure count go into local SQLite. A separate command uploads those totals. No changes to MCP connections, permissions or model traffic are needed.

## Local use

The host CLI bundles the `/hook` entry as a separate executable. Keep that entry separate from the uploader, key store and network code. Use Node 26 with its permission model and the resolved absolute path to the installed bundle (avoid symlinks). For example, the following command lets a Codex hook read the bundle and local mapping and update the counters. It grants no network access.

```sh
node --permission --allow-fs-read="/opt/tools/hook.mjs" \
  --allow-fs-read="$HOME/.config/pools" --allow-fs-write="$HOME/.config/pools/counts" \
  /opt/tools/hook.mjs codex
```

Create a private `~/.config/pools/tools.json` to opt in. Use the exact HTTPS origin of the intended destination. Do not include paths or credentials.

```json
{
  "enabled": true,
  "origin": "https://example.org",
  "bindings": [
    { "client": "codex", "alias": "tickets", "domain": "mcp.atlassian.com" },
    { "client": "claude", "alias": "local", "package": "mcp-atlassian" },
    { "client": "claude", "alias": "code", "domain": "gitlab.com" },
    {
      "client": "codex",
      "alias": "custom",
      "connector": "jira",
      "actions": { "read": "get_issue" }
    },
    { "client": "codex", "alias": "dispatch", "source": "service" }
  ]
}
```

Bindings declare which package or service domain an alias refers to. Update them after a rename. The hook never reads MCP configuration. Review exported labels with `preview()` from `@iii-workers/pools-tools/client`. A local mapping can contribute one of these labels. All other pairs become `unknown/unknown`. Never grant access based on these declarations.

Install **one** regular user command hook per event, matching `^mcp__`. Run asynchronously with a short timeout for interactive use. A client that exits immediately can stop a background hook before its last count is recorded. For short-lived commands, a synchronous hook with a short timeout trades a bounded wait for better coverage. Use the client name as the one argument. Leave detailed logging off. Review hook trust in the client. Hook input can contain the entire call and result, so never pipe it to an uploader or log it.

| Client | Event | Coverage |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/hooks/) 0.178.0 | PostToolUse | Successful MCP results only. The native error metric also counted permission refusals in a local test. |
| [Claude Code](https://code.claude.com/docs/en/hooks) 2.1.351 | PostToolUse and PostToolUseFailure | MCP success and non-interrupted execution failure. Use regular user hooks only. Managed hooks can also emit PostToolUse on failure. |

Unsupported shapes, ambiguous names, events over 4 MiB and unavailable storage lose observations. The hook exits silently. Disable it by removing the hooks and configuration. Remove the private `counts` directory to erase local totals.

## Transport and service integration

The host obtains a fresh, short-lived tools-only key for each call to `upload(origin, key)`. The uploader drains counters for that origin in one transaction before sending a JSON array to `POST /access/v1/tools`. It follows no redirects. A missing response leaves delivery uncertain. Never resend a drained batch, even with a new key. An interruption can leave the report short. Upload regularly, including before Tuesday 00:00 UTC for the previous Monday–Sunday week. Use a separate OS profile per participant. Counts are self-reported and unsuitable for billing or access control.

Counting is off by default. With `POOL_TOOLS=enabled` the managed Pools worker serves `POST /access/v1/tools` on its private socket. The public entry point must forward this route. The worker verifies a tools-only key before reserving a claim. That check cannot supply the caller for counting. Only the subsequent consumption can. The worker writes no per-upload request event, even on refusal.

A team host calls `openToolUsage` once per active writer generation. Only an explicit `POOL_TOOLS=enabled` selects counting. If the collector is unavailable, omit the intake callback, return no report and skip flushing. Limit uploads to 16 KiB and disable body and header logging. Supply an abort signal covering the entire request with a five-second deadline. Run construction, counting, flushing and reads under the host's private SQL boundary, including the generation check. The intake protects preparation itself. Its separate claim deadline still applies if the sender disconnects.

The host supplies `createToolUsage(check, pool)` with a stable pool ID, a generation check and an Effect SQL client. The generation check runs in each independent transaction. Use PostgreSQL with a trustworthy database clock and retain the calendar table across writer changes. SQLite with subsecond database time also supports the package interface. Never fall back to application time if the database clock fails.

For each upload, the gateway's `productionToolIntake` runs `prepare()` before asking Access to consume anything. It invokes the returned function immediately and once to hold the affected weeks. Pass only the verified caller, the parsed array and both directory fields from that same consumption to the reservation's `accept`. Never put them into an iii function, log, event or span. Invalidate before releasing on an uncertain claim, interruption, rejected batch or failed count. Release without invalidating on a definite refusal or successful count. Never retry. Respond with HTTP 204 for an accepted batch. Acceptance does not guarantee inclusion.

The four-method `Usage` interface is still available. Its direct `accept` and `completed` calls supply no directory evidence. An observation without valid evidence contributes nothing. It cannot erase an earlier observation. Run `flush()` every minute and restrict `report()` to an authorized console session.

The collector holds at most 32 live reservations across the pool, even if one person makes them all. A further hold fails before consumption. Each holds at most 16 distinct week and action pairs across the current and grace weeks, one caller (up to 16,384 characters) and one directory snapshot. An oversized or malformed batch is refused as a whole. Only the first successful release of the reservation adds its staged counters. A lost reply from Access, cancellation or five-second expiry discards just that reservation. If the client loses the final HTTP reply after counting, Access has already consumed the key. Reusing it fails. A new key represents another upload and cannot deduplicate a resubmitted batch.

Use `source: "service"` for aliases already measured at dispatch to avoid counting a call twice. Set `source: "client"` explicitly to count ambiguous wrapper and discovery names on a direct third-party server. Leave service counting off unless the producer can verify both the principal and the resolved completion and reserve the observation before admission.

## Reading a report

The report shows the four latest closed weeks in UTC after a one-day upload grace period. The local collector stores immutable reports and a calendar marker per pool. Its own reader requires an exact match to a row committed by the current writer. A restart hides earlier releases and discards open observations and their privacy evidence. Startup weeks and their preceding grace periods stay hidden. Each clock observation covers the following Monday in the calendar, including an idle flush. Replacement skips the adjacent week and any later week covered by that marker, even after the clock goes back. Frequent replacement can leave all four weeks unavailable. Drain old readers before switching. Do not backfill or convert old rows. A closed report counts only observations received. It cannot establish complete client coverage.

A row needs three distinct verified callers of the same connector and action in the same directory revision and history. This includes `unknown/unknown`. Each week tracks up to eight directory snapshots per action, keeping the first eight without eviction. Later snapshots contribute nothing to that action. A directory update or Access restart can start a new snapshot. Device sign-in, key issue and rotation leave it unchanged. People in different snapshots never combine to reach three. Only counts from independently qualified snapshots add together.

`count` sums the rows shown that week. `recognized` sums the named rows. Their difference counts only the displayed unnamed calls. One or two people using a tool alone contribute nothing to these figures, so the totals can undercount actual use. If no action qualifies the week stays unavailable. A row of three calls tells a reader that three people made one call each.

A failure count appears only if at least three distinct people reported failures and at least three reported successes for that action in the same snapshot. A person can qualify on both sides. Missing failure signals qualify on neither side. No failures, all failures and withheld outcomes look the same (`null`). A row adds only qualifying reported failure counts. Weekly `failures` adds just those displayed counts and is null when none are shown. Neither figure establishes a failure rate for all calls.

For each threshold the collector keeps 32 in-memory trials with eight bins each. One caller occupies one bin per trial, so collisions can only withhold. With independent uniform samples, the chance of withholding for three distinct callers is `(1 - 7 × 6 / 64)^32`, under 1.5 × 10⁻¹⁵ per threshold. Occupancy and salt are discarded once a trial reaches three. The collector retains no list of callers and persists no caller, digest, salt or occupancy.

## Ledger releases

The host can supply an enqueue function to `createToolUsage`. It receives only the released week, on a fresh insert inside the collector's transaction. Use the same SQL client and transaction to write the outbox row. Return true only for a new delivery. Return false to retire the sample without saving a new local report when the week already has a delivery or receipt. A failure rolls back both writes. Do not make a network call or publish from a later scan of existing rows.

The managed delivery format is one compact JSON `ToolWeek` per pool and Monday. Only the released counts and catalog names can leave the collector. With fewer than three verified callers there is no release. A missing week and a withheld week look the same in `ledger::tools::report`, with null counts and no actions. There are no cross-week figures or team or client filters.

Ledger keeps the first release even after a collector restart. Replaying its exact bytes is harmless. A different release for that week conflicts and must never replace the first. Restore the calendar and Ledger together and verify signed tool-week coverage before resuming. If only the calendar rolls back, keep Ledger's version. If Ledger loses a week, leave it unavailable. Never rebuild a lost week from partial uploads, even if both stores roll back. A signed week missing after expiry still requires operator review. See [Ledger's restore instructions](../../workers/ledger/README.md#weekly-tool-counts).
