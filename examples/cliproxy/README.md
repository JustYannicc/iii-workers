# A private CLIProxyAPI executor for gateway

This optional command embeds the Codex and Claude executors and OAuth clients from [CLIProxyAPI v8.1.29](https://github.com/router-for-me/CLIProxyAPI/tree/v8.1.29). It uses the release unchanged. The Go module path places this command under CLIProxyAPI because the executor constructors are internal. The build is local to this directory. The path does not identify a published module. Include the [license](CLIProxyAPI-LICENSE) and applicable dependency notices with a binary.

The caller must authenticate requests, enforce model and account policy, hold a current lease, and obtain a reservation for each dispatch. Use only subscriptions and integrations explicitly authorized by the provider for this use. A working login establishes no such permission. No consumer subscription has been tested here.

## Build and test

For the Linux ARM64 image, follow the [proxy build instructions](../pool-runtime/README.md#build-the-proxy-image) to include a reviewed dependency notice document with the executor.

Run these commands in this directory with Go 1.26.10 or newer on Linux or macOS.

```sh
go mod verify
go test -race ./...
go build -o /tmp/pool-proxy .
```

Tests terminate SOCKS5 and TLS locally with a temporary trust root. They exercise real provider executors, simulated token exchanges, quota reads, streaming, failures and interrupted refresh. They use a stand-in for the private vault socket. A gateway WebSocket turn arrives here as one HTTP request for an event stream. The command never accepts an upgrade.

## Private sockets

Run one process per task with fresh directories, owned by the service user. Supply absolute paths through these environment variables.

| Variable | Purpose |
| --- | --- |
| `POOL_PROXY_SOCKET` | HTTP listener on a private Unix socket, mode 0600. Only gateway should reach it. |
| `POOL_PROXY_KEY_FILE` | Fresh shared task key, 64 lowercase hex characters without a newline. |
| `POOL_VAULT_SOCKET` | Gateway's lease-checked Unix socket for pre-granted iii secrets. |
| `POOL_VAULT_KEY_FILE` | Independent persistent encryption key in the same format, readable only by this command. Keep it across restarts. |
| `POOL_SOCKS_SOCKET` | Unix socket for SOCKS5 CONNECT with remote DNS. |
| `POOL_ACCOUNTS_FILE` | Operator-controlled JSON array of authorized routes without credentials. |

The process only needs Unix sockets. Deny IP sockets, alternate network paths and writes outside the listener directory at the runtime boundary. Give it read-only mounts for its inputs. Require the SOCKS worker to check the current lease and route before each connection. Restrict TLS destinations to port 443 on `auth.openai.com` and `chatgpt.com` for Codex or `platform.claude.com` and `api.anthropic.com` for Claude. The command uses the system TLS roots and supplies its own transport to the stock clients. It sends no local DNS queries and accepts no proxy overrides. The `check` argument probes process health only. Admission still needs fresh inventory and an active lease.

An example of a slot for an operator-approved model follows.

```json
[
  {
    "account": "slot-a",
    "provider": "codex",
    "bucket": "quota-a",
    "shared": false,
    "maxStreams": 2,
    "models": [{ "model": "gpt-5", "aliases": [], "restriction": null }]
  }
]
```

Use opaque account and bucket names starting with a lowercase letter and containing up to 48 lowercase letters, digits or hyphens. Keys under the same provider quota need the same bucket and `shared: true`. Give each model an explicit restriction. Use `null` only for unrestricted access. Otherwise supply `organization`, `workspace`, `project`, `product`, `group` and `expiresAt` in epoch milliseconds. Only canonical models are accepted for dispatch. The operator supplies the entitled model list. Quota and health come from the providers. The executor rejects incomplete windows and unsupported limits. A limit of 10,000 represents a full subscription window in basis points. Fractional Claude utilization through 1 is treated as a ratio, larger numbers as percentages.

Slots for `google-ultra`, `meta` and `xai` are accepted but inert: they never sign in, dispatch, read quota or contact a provider, and `POST /capabilities` reports them as `unsupported`. At startup the command prints one line per inert slot to stderr saying it is configured and will not be used. A configuration it cannot use stops startup with one line on stderr naming the variable or the slot (by its account name, or by position when the name itself is invalid) and what is wrong, never a value from the file or a key.

## Capability timing

`POST /capabilities` waits up to eight seconds for concurrent observations, or less if the request ends sooner. A slot that has not answered is `unavailable`. Other slots keep their own results. A missing member of a shared subscription prevents the other members from confirming that quota. A known connection with an uncertain quota returns `unknown_quota`. A fresh, fully used quota still confirms a connection.

The wait budget leaves time to deliver the response to a caller with a ten-second deadline. It does not extend the quota cache. `POST /inventory` waits up to 20 seconds the same way: a slot still probing after that, such as one rotating its grant, reads as disconnected, and the other members of its shared subscription read as unhealthy with no windows until it answers again, as a missing member does here. A rotation can therefore take a whole shared subscription out of routing for its drain and exchange, about three and a quarter minutes at most, and again after each refused drain.

## Credential lifecycle

Provision one existing `secret://pool.<account>` vault record per slot with the literal value `empty` and gateway as its only consumer. Never put a provider token in this file or in a request to an iii function. The private bridge resolves the record and conditionally updates it through stock secrets. It cannot create records or issue grants. The backing store must preserve compare-and-set across restarts and prevent rollback to a consumed grant.

The admin initiates sign-in through the gateway. The authorization link contains a PKCE challenge and a five-minute state bound to the slot and authenticated admin session. Only the corresponding localhost callback can finish the exchange. No callback is fetched. An existing slot remains bound to its provider account. Envelopes use AES-256-GCM with the slot and provider as authenticated data.

A slot has at most one pending sign-in. While it is unexpired, `POST /start` from another admin session answers `409`. The session that started it can start again, which replaces its own sign-in, so a lost reply never locks that admin out. Every refusal of `POST /start` or `POST /complete` has an empty body:

- `409`: nothing was written. Another session's sign-in, a running credential change or an unresolved record holds the slot, the record could not be read, the authorization link could not be made, or the session, state or callback does not match. A `complete` refused on its session, state or callback, or while the slot is held, leaves the pending sign-in as it was. Once those match, the sign-in is used up whatever follows, so after a later refusal (the record changed or could not be read, the provider exchange failed, or the credential belongs to another provider account) start again.
- `502`: the provider issued a credential and the vault did not confirm storing it. The record may hold it. Treat the slot as needing reconciliation, as for a lost rotation reply, and do not start again until it is resolved.
- `403`: an unknown, inactive, unsupported or service slot, or a session that is not a 64-digit binding on `start`.

An authenticated `POST /sign-in/pending` with `X-Pool-Account` and body `{}` answers `{"pending": true}` while a sign-in for that slot has started and neither completed nor expired, or while a sign-in step or credential change, such as a grant refresh, is running on it. Otherwise it answers `{"pending": false}`. It answers at once, without waiting for the slot. It says nothing else about the sign-in, not who started it or when, and contacts no provider or vault. An unknown, inactive, unsupported or service slot, or a body with a non-empty field, gets `403` or `400` with an empty body.

Only the inventory and capability probes rotate a grant, never a request: a request holds its account, and the gateway waits for an account to go idle before changing its record. A probe rotates once the remaining lifetime is at most two hours, or half the credential's lifetime when that is shorter. Records written before issue times were stored use the two hours. The lead is a default, not a guarantee: it should exceed the gateway's drain bound plus its longest turn, and provider lifetimes vary. A rotation runs apart from the probe that started it: an inventory or capability read stops waiting for it (after 20 or 8 seconds) and reports that slot as not connected, while the rotation goes on. Its claim may wait up to two and a half minutes for the gateway's drain, so keep the gateway's drain bound under two minutes; the provider exchange and commit then get 45 seconds of their own. On SIGTERM, or when the server stops on an error, no new claim starts and a claim still waiting on the gateway's drain is let go; the gateway abandons a drain whose client has gone, so nothing is written. A rotation past its claim gets up to 45 seconds to finish its exchange and commit. The whole stop, open requests included, takes at most 100 seconds, inside a platform's 120-second limit. A claim whose drain had just ended when SIGTERM came can still be written with nobody left to commit it, which needs the same reconciliation as a lost reply. Set the container's stop timeout to 120 seconds, the most a platform such as AWS Fargate allows; its default is 30 seconds. A shorter timeout can kill a rotation between the provider exchange and the commit, leaving a claim in the vault that needs operator reconciliation and a new sign-in. A request refuses a credential with a minute or less left, so the router picks another account. When the gateway answers a claim with `409` `{"status":"not_rotated","reason":"drain_timeout"}`, nothing was written: the old credential stays in use while it has more than a minute left, and the slot waits five minutes, or a quarter of the remaining lifetime if that is shorter, before claiming again. Between claims, `POST /capabilities` reports the slot as `not_rotated`, its method still `loopback`, and the gateway routes to it as before, since `/inventory` does not change. Watch stores and publishes a `not_rotated` reading exactly as a `connected` one, so only this answer names the status. Each retry claim below still shows there: refused again, it holds the slot unavailable for the gateway's whole drain bound, once per backoff, as it did before this status existed. A quota that could not be read still reports `unknown_quota`, so `not_rotated` always comes with fresh balances. While a later claim waits on the drain, the slot reads `unavailable` like any credential change, then `not_rotated` again if that claim is refused too. It returns to its usual status once a refresh commits or the slot signs in again, and becomes `unavailable` once the old credential is down to its last minute. The refusal is kept in memory only: after a restart the first probe that finds the credential due claims at once, and the slot shows what that claim gets once it ends, so a restart never reports a refusal it did not see and hides one only until that claim is answered. A conflict that is not this exact answer, or a refused commit, still makes the slot `unavailable`.

Before rotating a grant the probe conditionally replaces it with a fresh encrypted claim. Both writes carry `X-Pool-Operation: refresh`, with `X-Pool-Step: claim` and then `commit`. Only the claim waits for the account to go idle. If the reply is lost, a fresh read can confirm a completed rotation. An unresolved claim blocks dispatch and new sign-ins even after a restart. Stop the writer and confirm that no rotation is still in flight before reconciling the record. If the grant is in doubt, revoke it and have the operator reset the record to `empty` before starting a new sign-in. Never restore an old token to retry a rotation.

During a credential change, `POST /capabilities` reports the affected slot as `unavailable` and keeps the other slots visible. An unreadable credential also makes the slot unavailable. Only an explicitly empty record can indicate a disconnected account. Service enrollment requires an empty activation.

The command does not start the stock management server, background scheduler, file watcher or access logs. It passes a single credential without a refresh grant to the selected executor and checks the final model, authorization and destination before allowing one provider request. Only an explicit rejection before output can return 429 to the gateway. A broken stream ends without replay.

## A credential replaced under a live request

A request keeps the credential it was admitted with until it ends. It must not go on once that credential is no longer the slot's record. That can happen when a gateway stops responding and a successor takes over: the successor runs in its own task with its own sidecar and changes the record there, which this command never sees as its own write. So the command ends a slot's live requests in two cases:

- It confirmed a change of the slot's record itself: a refresh claim or commit, a sign-in or an enrollment. The gateway drains a slot before it changes the record, so normally nothing is live then. A claim the gateway refused with `409` `not_rotated`, or one whose answer never came, ends nothing.
- Its watch says so. While a slot has a live request, the command reads the slot's record through its vault socket every 5 seconds. A record that changed or became `empty` ends the requests admitted on the old one at once. No HTTP answer to 3 polls in a row, over at least 15 seconds, means the gateway is frozen, and ends all of the slot's requests. A single lost or slow poll ends nothing. A refusal is an answer: the gateway refuses reads while it drains a slot, so refusals end requests only after three minutes, longer than any drain the gateway allows. A new admission reads the record too: once the slot's probe has taken in a newer record, an admission on it ends the requests on older ones (before that, admissions on it are refused and the next poll ends them). A record read that comes back late ends only requests admitted before that read began; one admitted since is left to the next read. A slot with nothing in flight is not polled. A service slot is watched through its activation record: a key replaced without a new enrollment stops new requests, not live ones.

A request ended before any output answers `502` `{"error":"unavailable"}`; a non-streaming request whose answer had already arrived delivers it, since the provider request is over. One ended after output breaks off without its final event, as a broken provider stream does here. The provider sees its client close the connection mid-response, and may still bill what it had already generated. Each cut writes one line to stderr with the slot and the reason, `changed`, `empty`, `unanswered` or `refused`, and nothing else. The line is best effort: it never makes the cut wait, so a blocked stderr can lose it.

The numbers depend on gateway settings this command cannot read. With the gateway's defaults, `POOL_LEASE_MS` of 30 seconds renewed every 5 seconds, a frozen gateway's requests end within 20 seconds of its last answer, give or take scheduling delay, while its lease still holds, so before any successor can change the record. Keep the lease minus its renewal interval above 20 seconds; with a shorter lease the cut still comes, up to about 20 seconds after a successor could change the record. Keep the gateway's drain bound under two minutes: three minutes of refusals leave about 45 seconds for the polls on either side of a drain. The silence rule also assumes a healthy gateway answers or refuses a plain read within 15 seconds. A gateway that bounds plain reads at 5 seconds answers a slow one with a refusal; without that bound, a read held longer, for example behind a slow secrets backend, counts as a missed poll. A gateway that has lost its lease but still answers refuses every read, and the command cannot tell those refusals from a drain's, so it ends that slot's requests only at the refusal bound. Such a gateway is still running, and ends its own streams when it loses its lease.

## Metered service accounts

The [Gemini Developer API](GEMINI.md) is an optional, separately billed service. It does not use a subscription.

The command has a separate, compile-time provider interface for metered calls. Without a registered provider it rejects service configurations at startup. A service slot requires `service: true`, `shared: true`, provider-specific limits in `metered`, an explicit project bucket, and canonical models with no aliases. Each metered provider has one project budget per pool. The project bucket and limits must match across every slot, including disconnected ones. The shared charge identifiers stay fixed across renames, key rotation and restarts. The provider must expose both rate and spend ceilings at account and project scope. They are static ceilings. The gateway must subtract durable charges and reservations until each reset.

The gateway must separately allowlist the slot for service grants and disable trace payloads. Provision the service credential through stock secrets as `secret://pool-key.<account>`. Grant only the gateway access. A verified administrator enrolls the slot by its opaque name. The activation record binds the digest of the granted key and configuration inside the encrypted vault record. No key or reference enters the enrollment request. The command resolves the grant again before dispatch. Rotation or a changed configuration requires a new enrollment. Removing the grant prevents further dispatch. The provider must check the exact destination and translated model before attaching the key. A subscription can never fall back to a metered service.

## Readiness and retirement

An authenticated `POST /slots` reports the configured account and provider names and the `service` and `inactive` flags. Gateway must compare the entire list with its expected slots before retiring any activation. `POST /vault-ready` repeats the comparison data only when every supported slot has a readable activation record and every active service key is available and valid. An active service with an existing activation must still match its approved key and configuration. An explicitly empty record permits enrollment. Neither endpoint contacts a provider or refreshes a grant.

To take a service slot out of use, retain its configured ceilings and set `inactive: true` in the trusted configuration shared by gateway and this command. Gateway checks its lease and the slot list and clears the old encrypted activation with a conditional write at startup. Keep the activation record granted to gateway. An inactive slot needs no service key grant, accepts no calls and contributes no capacity. Keep the slot until all of its charges and reservations have expired. `POST /accounting` returns the configured metered windows, including inactive ones, without reading credentials. Its rows are always disconnected and unsuitable for admission.

Complete a successful inactive startup before reactivating a retired slot or replacing a key. Verify that the old activation has been cleared, then provision the new grant, restore the active configuration, restart and explicitly enroll the slot again. Editing a file without starting gateway does not invalidate an activation.
