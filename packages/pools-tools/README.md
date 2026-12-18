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

In an opted-in gateway, construct one `createToolUsage(check, pool)` from `@iii-workers/pools-tools/server` per active pool. Supply a stable pool ID, a generation check inside the SQL transaction and an Effect SQL client. Limit the request to 16 KiB and disable body and header logging.

Have Access verify and consume the tools grant in one transaction before calling `accept`. Only a confirmed claim may proceed. Reject reuse with HTTP 401, including concurrent requests. If the claim or intake has an uncertain outcome, stop without retrying. Pass only the verified stable caller and parsed array to `accept`. Never put either into an iii function, event or span. The counter keeps no grant or replay history. Two batches with identical totals and different fresh grants can represent separate observations.

Return HTTP 204 on success. Run `flush()` every minute. Read `report()` only from an authorized console session.

Use `source: "service"` for every alias of a dispatcher measured at dispatch. Wrapper and discovery names such as `iii_call`, `call`, `skills`, `search` and `describe` are ambiguous. To count these names on a direct third-party server, explicitly set `source` to `"client"` for that alias. A service with an independently verified principal calls `completed(caller, wrapper, functionId, failed)` once after executing the resolved target of either wrapper. Other wrapper names are refused. Never use policy, discovery or wrapper traces as completions. Leave unverified dispatchers unmeasured. Keep service measurements off the response path.

## Reading a report

The report shows the four latest closed weeks in UTC after a one-day upload grace period. SQL stores only immutable released weeks. A restart discards open observations and their privacy evidence together. A closed report counts only observations received. It cannot establish complete client coverage.

Each slice needs at least three distinct verified callers. Independent random bins in memory give a lower bound on that number. Collisions can hide a slice. Only aggregate occupancy is tracked until the threshold is met. No caller, digest, salt or occupancy is persisted. A small action or unnamed remainder hides the entire partition, including recognition coverage. A small success or failure group hides that action’s failure count and the weekly failure count. Each other action qualifies separately. The weekly failure count requires complete and safe outcomes for every action, including unnamed calls. Reports have no time, client, team or caller filters.

Divide `recognized` by `count` for the share of observed calls with known names. The difference counts unnamed calls. Reported failures are included in the count. A separate failure count, including a measured zero, requires reliable failure signals from every contributing source in the slice and a safe outcome split. Null means unknown or withheld. The client list describes supported signals. Missing tools and uninstrumented clients do not establish zero use.
