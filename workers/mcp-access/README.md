# mcp-access

Lets agents read a managed MCP account when the person has granted access on the Connections page. Each call checks the grant, the current sign-in and the tool's read-only mark. The MCP client checks the granted sign-in again on the session that runs the tool.

## Install

Reads need two other workers on the same engine, and fail closed with `Unavailable` without either:

- this repository's Connect, which records the person's grants and serves `connect::mcp-grants::list` to this worker alone;
- iii's mcp-client in a version that offers managed bindings and checks them when it runs a tool, started with `III_MCP_CLIENT_BINDING_READERS='["mcp-access"]'`.

Before anyone can sign in or grant access, set up the managed accounts as [Connect's README](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#mcp-servers-whose-accounts-are-mcp-client-entries) describes: the Cloudflare service entry, mcp-client's `III_MCP_CLIENT_MANAGERS`, and agent-guard hooked, with `mcp::cloudflare-*::*` on its deny list or in mode `default_deny` with `mcp::*` in `readOnlyOnly`.

After `pnpm install` at the repository root, pack Connect and this worker, then start both bundles on the scratch engine beside the managed mcp-client.

```sh
connect_bundle="$(pnpm pack-worker connect)"
access_bundle="$(pnpm pack-worker mcp-access)"
dir="$(mktemp -d)"
mkdir "$dir/connect" "$dir/mcp-access"
tar -xzf "$connect_bundle" -C "$dir/connect"
tar -xzf "$access_bundle" -C "$dir/mcp-access"
pnpm engine --with "$dir/connect" --with "$dir/mcp-access"
```

## Quickstart

Sign in and grant agents access on the Connections page. Substitute the managed server name in this call.

```sh
pnpm call mcp-access::read '{"server":"<server>","tool":"whoami","arguments":{}}'
```

The function returns the tool's response under `result`. A missing grant gives `NoGrant`. A signed-out account gives `NotSignedIn`. After a change of account, `AccountChanged` asks for a fresh grant.

## Configuration

`reviewedReads` lists server name prefixes and the tools reviewed for each. It defaults to `[{"prefix":"cloudflare-","reads":["whoami","dns_records"]}]`. An empty list stops all reads. The worker waits for its first successful settings read before allowing calls. The settings schema and the worker both reject `execute`, `docs` and `search`.

## What a grant covers

The grant must name the requested server and allow exactly `["*"]`. The live sign-in must match the granted fingerprint and generation, so signing in again needs a fresh grant. The broker sends that fingerprint and generation with the call, and mcp-client refuses it if the sign-in changed in between.

Only model-visible tools registered by mcp-client with a true read-only hint qualify. A tool can have a view. The view reader and app-only helpers are excluded.

## Permissions and privacy

Allow agents to call `mcp-access::read`. Keep MCP client management and the configuration callback denied to agents. A grant covers only reads through this worker: whether agents also reach a managed server's tools directly is up to agent-guard, which with the deny entry refuses them all, and in mode `default_deny` opens those its settings or the person's choice names. The broker supplies the granted binding itself. Its wide event records the server, tool and decision. It leaves arguments and results out of logs and disables function payload tracing.
