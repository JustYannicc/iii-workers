# pools

Use an existing private model gateway from Codex, Claude Code or T3 Code. The gateway must expose the access device and key endpoints on the same trusted HTTPS origin as its model API.

## Install and sign in

Use Node 24.22.1 or later in the 24 line, or Node 26.12.1 or newer. Install a verified archive with `pnpm add --global ./justyannicc-pools-0.1.0.tgz`. Keep the installation in place while using a profile.

The archive needs registry access or a populated package cache for Effect, jsonc-parser and @napi-rs/keyring. Keep optional dependencies enabled. The CLI loads the native keyring binding at startup. Install on the target machine so the package manager selects the right OS, CPU and Linux libc. Linux needs an unlocked Secret Service on the session bus.

### Build and verify an archive

From this package directory in a workspace with dependencies installed, run the following with Node 26.15 and tar available.

```sh
pnpm pack
pnpm verify:pack ./justyannicc-pools-0.1.0.tgz
```

The check reads the packed manifest, executable modes, shebangs, licenses and generated imports. It compares runtime dependencies and the keyring platform packages with the workspace lockfile. It runs neither executable and cannot confirm registry reachability or native loading. The workspace helper is bundled. The hook and counter only import Node built-ins.

### Sign in

```sh
pools login --url https://models.example.com --client codex
codex --profile pools
```

Supply the origin your operator gave you without `/v1`. Check the sign-in site before entering the displayed device code. The access service handles the OIDC exchange. The CLI keeps one session and its origin together in the OS keychain. There is no file fallback. Omit `--client` to sign in without changing client files.

## Clients

Close the client before configuring or removing its profile. Configure each client separately.

| Command | How to use it | What changes |
| --- | --- | --- |
| `pools configure codex` | `codex --profile pools` | A separate `pools.config.toml` under `CODEX_HOME` or `~/.codex` adds a Responses provider and command authentication. Requires a Codex version with named profile files, such as 0.178.0. |
| `pools configure claude` | `claude --settings "$HOME/.config/pools/claude.json"` | An extra settings file selects the gateway and `apiKeyHelper` for that invocation. Requires a POSIX shell. Use Claude models with the Messages API. |
| `pools configure t3` | Restart T3 Code and select Pools. | Adds a Codex instance under `providerInstances` in `userdata/settings.json` under `T3CODE_HOME` or `~/.t3`. Start T3 Code once first. Requires an installed Codex CLI and support for instance launch arguments. |

The Pools Codex profile and T3 Code instance disable provider web search because shared accounts refuse hosted tools. Run `pools configure codex` or `pools configure t3` again to update an unchanged older profile. A session that used provider web search cannot continue through a pool. Start a new session.

A managed pool uses the same gateway origin, client profile and model API. Sign in with `pools login` to let the helper obtain a member key. A personal proxy key cannot identify a pool member. If the gateway returns HTTP 404, check the origin and ask the operator whether the route is enabled.

Use a trusted project and shell free of provider credentials, custom headers, conflicting endpoints and launch overrides. Check active settings before sending a prompt. Managed policies and client settings can override local choices. Personal MCP servers remain under your control. No hooks are installed.

Run `pools undo codex`, `pools undo claude` or `pools undo t3` when removing or upgrading the installation. A nonsecret record of the original helper paths under `~/.config/pools` keeps undo available after a runtime or CLI upgrade. Configure again to use the new installation. After logout add `--url` with the original origin. Undo checks the generated values before removing them and keeps other settings, including later MCP edits. If an edit interrupts a file change, inspect any sibling file with a `.pools-recovery-` suffix before proceeding. Resolve a stale session lock only after confirming no login or logout is running.

## Credentials and checks

- `pools doctor` discovers models and sends one small chat completion per provider. This uses quota. It reports provider results and exits unsuccessfully if any check fails. Check private DNS, network access and certificate trust for connection failures.
- The helper `pools key --url <origin>` supplies a short inference key to a pipe. The client refresh interval is five minutes. `pools rotate` invalidates previous short keys for this session. Restart clients to clear cached credentials.
- Only for clients without a helper, pipe `pools key --static --url <origin>` directly into a trusted secret importer. The key lasts at most 90 days. Pipe `pools rotate --static` the same way to revoke and replace all static keys for this session. Keep pipes out of command tracing, logs and files.
- `pools logout` revokes the session and its keys before clearing the keychain. Logout leaves the profiles available for a later login to the same origin.

The CLI reports which operation was refused when it receives the exact refusal for that request. A device sign-in refusal means this attempt issued no session. The code may already be spent. Never reuse it. The CLI polls again only when Access says to wait or slow down, or when the Gateway rate limits a poll and the CLI adds five seconds to the polling interval.

A server error, including HTTP 503, a lost response or an unexpected reply can leave a credential change unconfirmed. Stop automatic helper invocations and ask an administrator to check the private audit log before trying again. For a key, check credential metadata too and have any lost key revoked. The key list does not show sign-in sessions. The CLI never repeats an unconfirmed write.

Logout clears the local entry only after confirmation from the gateway. A refusal tells you what this attempt did. It says nothing about whether the session was already expired or revoked. A confirmed logout followed by a local keychain error is safe to repeat after unlocking the keychain.

### Match a key for revocation

When issuing a key, add `--show-reference` to `pools key --url <origin>` (with or without `--static`) or to `pools rotate --static`. Keep stdout piped directly to the trusted importer. The CLI prints the new key's full UUID on interactive stderr only. Keep the full reference and key kind so an administrator can identify this key for revocation. Never share the key or the session.

The CLI requests no reference when stderr is redirected or combined with stdout. It stores no reference. The member session cannot look up a previous key. If an older gateway omits the reference or returns an invalid one, the valid key still goes to the importer and the terminal reports that the reference is unavailable. Do not guess from a partial match or repeat issuance or rotation to recover an ID.

## Administrator commands

If Access cannot verify enrollment history, resolve the cause and check the current directory before restarting tracking. An already verified store refuses the command without changing tracking.

```sh
pools admin rebaseline-enrollment /absolute/path/to/verified/release --url https://gateway.example.org
```

Use the verified release directory. The CLI checks its owner, permissions, paths and manifest shape. Verify the archive digest independently before unpacking. Keep the directory and its `commands` directory owner controlled, mode 0700, and free of symbolic links. Run the command on one host that can open a browser for administrator sign-in and can read the private Access configuration file and its database login. Set `ACCESS_CONFIG_FILE` and `POOL_NAME` in that invocation's environment. Keep Access running with its active lease. The setup command takes the directory lock used by membership revisions. If this host cannot open a browser, this CLI has no remote or device administrator sign-in flow. Use another trusted operator host with a browser. Do not copy the administrator session between hosts.

On success, this command writes an audit record and starts a new enrollment period. Only full local days starting at or after the cutoff can show figures. The partial day and all earlier days have no data.

`Enrollment rebaseline refused.` means this attempt left the baseline unchanged. Access may still have recorded a refusal. A timeout or an unexpected setup reply leaves the outcome unknown. Check the Access audit and usage history before trying again. A logout failure is reported separately. Never repeat the command to log out.

`pools admin status`, `pools admin models set`, `pools admin revoke` and `pools admin disconnect` work without a terminal. Each command still opens a separate browser sign-in. A device login never grants administrator access. The CLI uses the gateway origin from your saved login or an explicit `--url <https-origin>`. Use the same origin for every step. If you set `--url`, repeat it for recovery reads and changes, even if you also have a saved login. Check the origin before approving anything. Never approve a sign-in you did not start or share the callback address. Whoever started the sign-in could use that address to finish it. Use a gateway that supports administrator sign-in and the operation you need. Check the origin and route configuration on HTTP 404. At administrator sign-in completion the CLI accepts a 404 as confirmation that no session was issued only for a timely, unredirected empty reply with `Content-Length: 0` and no `Content-Type`. A 404 never proves the code is unused.

Access needs an authorization endpoint and a public client that accepts `http://127.0.0.1/callback` on a dynamically assigned port with PKCE S256. If the identity provider accepts only exact addresses, the operator sets `adminCallbackPort` in the [Access policy](https://github.com/JustYannicc/iii-workers/blob/main/workers/access/README.md#fix-the-administrator-callback-port) and registers that address, for example `http://127.0.0.1:28741/callback` for port 28741. There is nothing to set in the CLI. It takes the port from Access and holds it before opening the browser. If the port is in use, the command stops, names the port and, where the system shows it, the program holding it. It never tries another port. Wait for any other administrator command to finish or close that program, then start again. If a command ends before the browser is done, close the sign-in tab and do not finish it. `Unexpected gateway response` at administrator sign-in can mean that this CLI is older than the pool's fixed port. Update it.

Use the browser on the machine running the CLI. The CLI listens on IPv4 loopback, validates the returned state and sends the code and verifier to Access once. Never resubmit the code, even if no session was issued. The CLI holds the administrator session in memory for one command and requests logout even on failure. Your saved member session and its keys stay in place. If administrator logout is refused or unconfirmed, check the private audit log. Keep the command's own result and do not repeat it to log out. The administrator session expires after 15 minutes.

### Connect or check one account

Run `pools sign-in <account>` for a configured slot, including when a provider requires a new sign-in. The operator adds or removes slots in the deployment's accounts file and restarts the service. The CLI opens the provider sign-in after administrator approval. Access checks the administrator session at both ends of that flow. Provider PKCE and credential exchange stay on the server.

Browser launch supports macOS or Linux with Python 3 and PyGObject. The CLI reserves both loopback addresses for the provider callback. Codex uses port 1455 and Claude uses 54545. Close competing sign-ins first. Complete the provider login within five minutes. Never copy a redirect address into a command or a support request.

If sign-in is blocked or the result is unconfirmed, run `pools admin status <account> --url <same-origin>` before doing anything else. This reads the current slot state. It cannot confirm which attempt succeeded. Never resubmit a callback.

If no link came back, Proxy may already have started sign-in. Each new command uses a fresh administrator session and cannot finish the previous session's sign-in. Wait up to five minutes for the pending sign-in to expire before starting again.

- `pending` — A sign-in or renewal is under way. Check again after five minutes. If the command says that the sign-in is waiting for the secret store, do nothing for up to 90 minutes. Disconnecting the account then would throw the sign-in away.
- `uncertain` — The pool can't tell whether the last sign-in or renewal still holds. Disconnect the account, then sign it in again. The pool keeps running.
- `connected` — Status can't tell which provider account is connected. An older credential may still be active. If you tried to switch accounts, confirm with the account owner or start a new sign-in on the same gateway and check the identity on the provider's consent page.
- `disconnected` — Start a fresh sign-in on the same gateway.
- `disconnecting` — Routing stopped. Follow [the disconnect checks](#disconnect-one-account) before signing in.
- `admin_disconnected` — An administrator disconnected the slot. It stays out until a fresh sign-in.

### Disconnect one account

Run `pools admin disconnect <account> --url <same-origin>`. The disconnect reply `disconnected` means the credential is absent. The later status for an administrator disconnect is `admin_disconnected`. Revoke access at the provider separately.

The HTTPS entry point must pass the writer's replies through unchanged and must never generate managed error replies itself. The CLI reports no change only for an exact refusal before this attempt could stop routing. An earlier disconnect may still be in effect.

If the CLI says `Disconnect unconfirmed`, run `pools admin status <account> --url <same-origin>`. Check `pool_account_audit` for the slot's `account.retire` state and `pool_admin_audit` for `accounts.disconnect`. A missing administrator audit row cannot rule out a change. If routing stopped but the clear is unconfirmed, the clear may already have succeeded. Repeating the same disconnect is safe before any new sign-in. Wait for status to confirm disconnection by an administrator before signing in again.

### Revoke one key

Administrators can revoke a member's key across teams in the directory. Run `pools admin keys` in a private terminal. If stderr is not connected to an interactive terminal, the command refuses before sign-in. It lists active key references, their kinds and expiry times in UTC. It cannot identify an owner. Obtain the entire UUID and key kind from a trusted source. Pages can shift, so list again before deciding.

Run `pools admin revoke <uuid>` only after an exact match. Supply the reference alone. Other keys and the member's session remain active. If the outcome is unknown, run `pools admin keys --url <same-origin>` and check the private audit log before any further action. A missing key may have expired or already been revoked.

For key revocation and model changes, only the writer's exact `503 {"error":"managed_unavailable"}` reply confirms refusal on HTTP 503. Treat a generic 503 as unconfirmed and check the result before trying again.

### Change model policy

Run `pools admin models` to read the policy revision and the enabled state of each provider and model visible to you. If stderr is not connected to an interactive terminal, the command refuses before sign-in. Use those exact names and the revision you reviewed. Quote each name for your shell. For names starting with a dash, put `--revision <n> --` before the two names.

```sh
pools admin models set <provider> <model> <enable|disable> --revision <n>
```

A change advances the revision by one. An unchanged setting keeps the revision. After a conflict, run `pools admin models --url <same-origin>` and decide whether the change still applies. Check the private audit log too if the result was unconfirmed. The CLI never retries the write automatically.

## Optional MCP counters

Use `pools tools preview` to see which connector and action labels can be counted. Signing in installs no hooks. To opt in, create a private `~/.config/pools/tools.json` with the exact gateway origin and map each local alias. For example, the following maps a server named `tickets` in Codex.

```json
{
  "enabled": true,
  "origin": "https://models.example.com",
  "bindings": [
    { "client": "codex", "alias": "tickets", "domain": "mcp.atlassian.com" }
  ]
}
```

Use Node 26.15 or newer for the hook. Add a regular user command hook matching `^mcp__` for completed calls. Use an absolute executable path and a trusted Node installation. Keep hook logging off.

| Client      | Command                   | Events                             |
| ----------- | ------------------------- | ---------------------------------- |
| Codex       | `pools-tools-hook codex`  | PostToolUse                        |
| Claude Code | `pools-tools-hook claude` | PostToolUse and PostToolUseFailure |

The launcher gives a separate counter process read access to its bundle and the Pools configuration directory, write access to the counts directory and no network permission. It ignores errors and stops the process after two seconds. Client events can contain full inputs and results. Only weekly aggregate counts go into local storage. Short-lived clients can miss asynchronous hooks. Missing observations and unavailable failure signals limit coverage.

Run `pools tools upload` explicitly to send totals. Each invocation requests a fresh tools-only grant before draining local counts. If the grant request fails, pending counts stay on the device. An empty queue sends no batch.

The gateway consumes the grant once before counting a batch. The CLI never reuses the grant or resends drained counts, even after a lost response. An interruption between draining and counting can leave the report short. A failed upload does not tell you whether the batch was counted. Do not recreate or replay it. Remove the hooks and mapping to stop recording. Removing the local counts directory erases unsent totals.
