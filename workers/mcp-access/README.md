# mcp-access

Lets agents read a managed MCP account when the person has granted access on the Connections page. Each call checks the grant, the current sign-in and the tool's read-only mark. The MCP client checks the granted sign-in again on the session that runs the tool.

## Install

From the repository root after `pnpm install`, pack and start the worker on a scratch engine.

```sh
bundle="$(pnpm pack-worker mcp-access)"
dir="$(mktemp -d)"
mkdir "$dir/mcp-access"
tar -xzf "$bundle" -C "$dir/mcp-access"
pnpm engine --with "$dir/mcp-access"
```

Reads require a version of Connect that lists MCP grants and an mcp-client that supports managed bindings and checks them at invocation. Include `mcp-access` in the client's `III_MCP_CLIENT_BINDING_READERS` array. If either worker lacks these functions, reads fail closed.

## Quickstart

Sign in and grant agents access on the Connections page. Substitute the managed server name in this call.

```sh
pnpm call mcp-access::read '{"server":"<server>","tool":"whoami","arguments":{}}'
```

The function returns the tool's response under `result`. A missing grant gives `NoGrant`. A signed-out account gives `NotSignedIn`. After a change of account, `AccountChanged` asks for a fresh grant.

## Configuration

`reviewedReads` lists server name prefixes and the tools reviewed for each. It defaults to `[{"prefix":"cloudflare-","reads":["whoami","dns_records"]}]`. An empty list stops all reads. The worker waits for its first successful settings read before allowing calls. The settings schema and the worker both reject `execute`, `docs` and `search`.

## What a grant covers

The grant must name the requested server and allow exactly `["*"]`. The live sign-in must have a generation and match the granted fingerprint. A new generation requires a stable identity with the same issuer, subject and account id, covering every granted zone. Clients that report no identity require a fresh grant after signing in again.

Only model-visible tools registered by mcp-client with a true read-only hint qualify. A tool can have a view. The view reader and app-only helpers are excluded.

## Permissions and privacy

Allow agents to call `mcp-access::read`. Keep direct access to managed server tools, MCP client management and the configuration callback denied to agents. The broker supplies the granted binding itself. Its wide event records the server, tool and decision. It leaves arguments and results out of logs and disables function payload tracing.
