# access

Verify a private client's key against a provisioned directory. Access checks one active team on every model request and counts enrolled people even when they make no requests. The engine offers a readiness check and daily headcounts. Private listeners handle credentials.

## Install

Build with `pnpm pack-worker access`. Run one instance with its relay inside a trusted network namespace. Use a separate PostgreSQL database per directory and an isolated writer role. Keep untrusted processes out of the namespace. A loopback listener relies on the host for isolation.

When the bundle is available in your registry and the protected files are mounted, add it with

```sh
iii call compose::add worker=access
```

## Quickstart

Without `ACCESS_CONFIG_FILE` the worker reports `{"ready":false}` and opens neither a database connection nor a private listener. An explicitly configured but unreadable or invalid file stops startup.

After the task acquires its database lease, start the worker with the protected files below. Check readiness with `iii call access::status`. A ready worker answers `{"ready":true}`. Provision a user and group before signing in.

## Configuration

Trust roots and access grants come from protected startup files. Only the operator may replace these files. Never send their contents through an engine configuration call. Restart after a change. Changing policy invalidates all sessions and keys. An issuer change requires a new directory.

- `POOL_NAME` and `POOL_OWNER_FILE` identify the active task. The latter contains its unique owner ID. At startup, Access looks up the active lease for that pool and owner in PostgreSQL. If the lookup fails, Access cannot start. It checks the returned generation at the start and end of each directory transaction.
- `ACCESS_PORT` (39871) and `ACCESS_SCIM_PORT` (39872) bind to IPv4 loopback. Set `ACCESS_SCIM_HOST` to `0.0.0.0` only where a container has to publish the provisioning listener, and publish it on the host's loopback. Access refuses to start with any other address. The internal listener has no such setting. On Linux, include both ports in the network namespace’s `net.ipv4.ip_local_reserved_ports` before starting any clients so outbound connections cannot take them. Terminate TLS at separate trusted ingress points. Disable request, response and header logging. Never expose the internal or provisioning paths on the model listener.
- `ACCESS_CONFIG_FILE` names an owner-only JSON file with `databaseUrl`, `scimDigest` and `policy`. Mount it from a secret store. The PostgreSQL writer URL requires `sslmode=verify-full` outside local tests. Give the writer a private schema, access to the lease row for locking and permission to create its tables. Never grant general engine SQL callers access to this schema. `scimDigest` is the lowercase SHA-256 hex digest of the provisioning bearer, a 32-byte random value encoded as unpadded base64url.

The policy fields are required. Empty permission lists grant nothing.

| Field | Meaning |
| --- | --- |
| `issuer`, `clientId`, `acr` | Exact OpenID issuer, registered public device client and required authentication context |
| `deviceEndpoint`, `tokenEndpoint`, `jwksUri`, `verificationOrigin` | Trusted HTTPS endpoints and origin of the user verification page |
| `authorizationEndpoint` | Optional. The issuer's HTTPS authorization endpoint for administrator sign-in. Register `http://127.0.0.1/callback` with any port as a redirect for `clientId` and allow the authorization code grant with PKCE (S256). Give the endpoint without a query: Access writes the whole query and refuses to start otherwise. Without it no session is ever an administrator. Adding it changes the policy, which invalidates all sessions and keys once. |
| `adminCallbackPort` | Optional. One fixed port for the administrator callback, for an issuer that accepts only the exact addresses registered with it. See [Fix the administrator callback port](#fix-the-administrator-callback-port). Without it each administrator command uses a free port of its own. |
| `teams` | Array of `{group,team}` mappings from [groups](#name-a-group) to team slugs |
| `admins`, `toolsOnly` | Arrays of [groups](#name-a-group). The first grants administrative access to team members. The second allows tool reporting without a team. |
| `entitlements` | Array of exact `{provider,organization,workspace,project,product,group,expiresAt}` grants. `group` is the external ID of the group that holds the grant. For a group without one, see [its other form](#name-a-group). Time is UTC epoch milliseconds. |
| `maxConcurrent`, `staticPerMinute` | Positive integers. The relay enforces concurrency. Access counts static key validations per person per UTC minute across rotations. |

### Name a group

The policy refers to a group in one of two ways:

```json
"teams": [
  { "group": "00g-example", "team": "blue" },
  { "group": { "displayName": "Green Team" }, "team": "green" }
]
```

A string is the group's external ID. Use it whenever your directory sends one: it never changes, so a rename has no effect. `{"displayName": …}` is the current name of a group **without** an external ID. The two never stand for each other. A group named like another group's external ID gets nothing from it, and a group that has an external ID is never found by its name. To see which kind a pushed group is, read it with `GET /scim/v2/Groups?filter=displayName eq "Green Team"` and look for `externalId`.

- A name counts exactly as written, capitals and spaces included. No two groups can have the same name, even in different capitals.
- **Renaming a group away from the name in the policy takes its rights away at once** and ends its members' sessions and keys. Renaming a group to that name grants the rights once its members have signed in again. Renaming any other group ends nothing. Whoever may create, rename or fill groups in the directory therefore decides who is on which team and who administers the pool.
- `admins` and `toolsOnly` take the same two forms, for example `"admins": [{ "displayName": "Pool Admins" }]`.
- In `entitlements`, a model restriction asks for the group by its external ID. A group without one needs a label for that: `"group": { "displayName": "Research", "label": "research" }`. The restriction then says `research`.

## Sign-in and key lifecycle

For Access exchanges, forward only the seven exact JSON POST paths below. See [Pools identity routes](https://github.com/JustYannicc/iii-workers/blob/main/workers/pools/README.md#identity-routes) for the full managed handover. Reject redirects, query strings and duplicate authorization headers. Keep request bodies within 4 KiB. Responses use `Cache-Control: no-store`. All expiry timestamps are epoch milliseconds.

1. `/access/v1/device/start` with an empty object returns `deviceCode`, `userCode`, `verificationUri`, `expiresIn` and `interval`. The last two are seconds. Keep the opaque handle private. The issuer's device code stays in memory.
2. `/access/v1/device/poll` with `{deviceCode}` returns `{session,expiresAt}`. Respect the RFC 8628 interval, including an extra five seconds on `slow_down`. Repeat on `authorization_pending`. Start again on expiry, denial, restart or a directory change. The issuer must support the nonce, requested authentication context and recent `auth_time`. Access verifies RS256 or ES256, issuer, sole audience, authorized party, issuance, expiry and subject. It never accepts an ID token supplied by the client.
3. Use the session as a bearer with `/access/v1/keys/issue` or `/access/v1/keys/rotate` and `{kind}`. Both return `{key,expiresAt}`. An explicit `includeCredential: true` adds `credential`, the random UUID that identifies the issued key in the administrator list. Match the entire UUID to select a key. Never ask for the key itself. Keep the UUID separate from the credential output and out of logs and analytics. Rotation revokes all keys of that kind in the session. `short` and `tools` last 15 minutes. `static` lasts up to 90 days. No key outlives its 90-day session. Each person can hold up to 128 active credentials of each kind.
4. `/access/v1/logout` with the session and an empty object revokes it and its keys. Retrying logout is safe. Never repeat a command to log out.

A device sign-in never grants administrator rights. Someone persuaded to approve another person's user code would otherwise hand over administration. Administrators sign in on their own machine with an authorization code, PKCE and a loopback redirect (RFC 8252):

5. The client generates a code verifier, starts a listener on `http://127.0.0.1:<port>/callback` (port 1024 or above) and sends `/access/v1/admin/start` with `{redirectUri, codeChallenge}`, the challenge being the unpadded base64url SHA-256 of the verifier. Access returns `{url, expiresIn}`. With `adminCallbackPort` set, the `redirect_uri` in that URL names the fixed port, whatever the client sent. The client must then listen on that port before it opens the URL, and stop if it cannot. Open the URL in the administrator's browser.
6. When the issuer redirects to the loopback listener, compare its `state` with the URL's and send `/access/v1/admin/complete` with `{state, code, codeVerifier}`. Access checks the verifier against the challenge before contacting the issuer, redeems the code itself and verifies the ID token as for device sign-in. It returns `{session,expiresAt}`: an administrator session for 15 minutes. Each started sign-in is single use and lasts ten minutes; a refused or failed completion means starting again.

An administrator session can only be used for administrator operations and logout. It issues no keys, so an administrator keeps their ordinary session and keys apart. Only a member of an `admins` group with a team can complete administrator sign-in.

The code lands on the machine of whoever approves, but whoever started the sign-in holds the verifier. An administrator never approves a sign-in they did not start, and never shares the callback address their browser was sent to: with it, the starter can finish the sign-in. The loopback listener accepts one callback whose `state` matches and ignores every other request.

### Fix the administrator callback port

[RFC 8252](https://www.rfc-editor.org/rfc/rfc8252#section-7.3) asks issuers to accept any port on a loopback address. Some compare the whole address instead, port included. For such an issuer, state one port here, once for the whole pool:

```json
"adminCallbackPort": 28741
```

Register this exact address for `clientId`, with your port: `http://127.0.0.1:28741/callback`. Use `127.0.0.1`, not `localhost`, and no trailing slash. Administrators set nothing. Their client reads the port from the sign-in address Access returns.

- Choose a port that nothing on the administrators' computers uses, from 1024 to 28999. Systems hand out higher ports to outgoing connections, on Linux usually from 32768 and on macOS from 49152. Access refuses to start with a port outside 1024 to 65535, with 1455 or 54545, which provider sign-ins use, with a port browsers block, such as 6000, or without `authorizationEndpoint`.
- Adding, changing or removing it changes the policy, which invalidates all sessions and keys once.
- **Check the spelling before you restart.** Access ignores a field it does not know, yet that field still changes the policy. A misspelled `adminCallbackPort` signs everybody out without fixing the port, and correcting it signs everybody out again. The same holds for any other unknown field in `policy`. After the restart, the browser's address during an administrator sign-in must name your port.
- Update Access before you set the field. An older Access ignores it, keeps using any port and still invalidates all sessions and keys.
- Update the clients too. An older client stops with `Unexpected gateway response` before it opens the browser.
- Only one administrator command at a time can wait for its browser on one computer. A second one stops and names the port.

A fixed port is easier to guess than a random one. If another program on the computer already listens on it, on `127.0.0.1` or on all addresses, the client stops with an error and opens no browser, so no code is issued. While the client holds the port, every connection to `127.0.0.1` on it reaches the client, even if another program starts to listen on all addresses.

If a command ends before the browser is done, close the sign-in tab, do not finish it, and start again. Another program can take the port once the client has ended and receive the late code. It cannot redeem that code: Access requires the verifier, which stayed in the memory of the ended client. But it could send the browser on to a sign-in it started itself, and the identity provider may approve that without asking because the administrator has just signed in. That program would then hold an administrator session for up to 15 minutes.

A possible later way for Okta is an app registered with a [client ID metadata document](https://developer.okta.com/docs/guides/app-cimd-registration/main/): one user reported in October 2026 that Okta accepts any loopback port there, but Okta's guide does not say so, and the document must be public.

Since this release a device session is never an administrator. A relay, console or command that took administrator rights from a device sign-in now gets 403 until it uses administrator sign-in.

Rolling back to an Access without administrator sessions: that version cannot read a stored administrator session and fails every request until none is left. Log out every administrator session, or wait 15 minutes for them to expire and let this version serve one directory request (a verification, not a readiness probe), before replacing it. An administrator who signs in meanwhile undoes this; rolling forward again recovers. Removing `authorizationEndpoint` and restarting this version also clears them, together with every other session and key.

Import `boundAccessClient(port, expected)` from `access/client` in the relay. Create it with the active lease and replace it when the generation changes. Use `verify` for inference, `consumeTools` for a single tool upload and `verifySession` for the team console and administrator operations; its `admin` is true only for an administrator session. A tools-only sign-in can issue tools keys and log out. It cannot open the console. Every verification checks the writer. Fail closed on errors. Recheck before each dispatch, retry and WebSocket message, and at least every 30 seconds during a stream. Terminate on denial or a changed principal. Enforce all entitlement fields and expiry at dispatch. Keep the opaque caller and credential IDs out of logs and analytics.

Use the bound client's `exchange(path, body, session, signal)` for the seven sign-in and key routes above. Pass at most 4096 bytes of JSON, no session for device and administrator sign-in and a session for logout, issue and rotation. Each exchange and verification opens one new loopback connection, checks a fresh readiness proof on it and sends the POST only on that same socket. A disconnect never triggers a reconnect or retry. This guards against a stale listener inside a trusted network namespace. It does not protect against a malicious process with the lease identity.

The proof has one second within a five-second total deadline, shortened by caller cancellation. Replies are bounded to 16 KiB. For exchange transport failures, return 503 before sending and 502 when `isAccessOutcomeUnknown(error)` indicates a possible write. Preserve explicit server errors, validate each reply before use and treat a malformed success as uncertain. Never retry automatically.

On the managed socket, `POST /access/v1/tools` returns 404 when counting is off. Set `POOL_TOOLS=enabled` on Pools to accept uploads. Issue a fresh `tools` key per batch. Pools verifies the key, reserves the affected weeks and calls `consumeTools` once before accepting counters. Private `POST /internal/tools/consume` checks membership and removes the key in one transaction. Only the winning call receives a principal, including across restarts. `verifyTools` only checks an unused key and cannot authorize intake. Never retry an ambiguous upload, issue a second key for it or fall back to verification. A crash between consumption and counting can lose the batch. This is best-effort reporting and no credential or replay identifier belongs in reports.

Verification rejects with `AccessVerificationError`. Map `isAccessDenied` to HTTP 401, `isAccessForbidden` to 403 and `isAccessRateLimited` to 429. Treat other failures as 503. A reply whose principal contains the key it verified counts as malformed on every route. On an outage or malformed reply, stop dispatch and keep the credential for verification after recovery. Never include the private response or bearer in an error.

On the private listener, an administrator session may call `listKeys(session, offset, signal)` and `revokeKey(session, credential, signal)` on the bound client. A relay may expose them only to administrator sessions. Those come from administrator sign-in alone, which needs both the starter's verifier and the code the issuer sends to the approver's own loopback listener. The first uses `GET /internal/keys?offset=0` and returns up to 64 active keys with only the UUID, kind and expiry. Follow `next` until null. Pages can change between reads. Check the full UUID before revoking, then refresh from the beginning. The second uses `POST /internal/keys/revoke` and accepts a key UUID only. A session, ordinary or administrator, cannot be a target. An absent key raises `isAccessKeyMissing` (404). On `isAccessOutcomeUnknown` (502), read again before deciding whether to repeat the change. Both operations record the actor and action in the private audit, with the selected key ID for a revocation. A model key grants no console or administrative rights. Only an administrator session receives current grants for restricted model controls. Match every scope field and recheck expiry on each change. The administrator role alone grants no restricted access.

A successful administrator revocation writes the private audit and enqueues `key.revoke` with outcome `applied` in the same database transaction. The shared `events_admin_outbox` receives no user or credential information. A failure to record the change prevents revocation. Reads, logout and refused requests enqueue nothing. Preprovision the table for restricted deployments and grant Access only insertion of `operation` and `outcome` there. In the managed layout, Access inserts through a view and Pools delivers pending records to the administrative Events index. Before startup, [verify that both roles use the same outbox](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/database.md). The private audit remains the authoritative record.

## Going back to an older Access

An Access from before groups could lack an external ID refuses to start with a policy that names a group by `displayName`, and cannot read a directory that holds a group without an external ID. To go back, first delete those groups through this version and take their names out of the policy. The older restore check refuses a backup of such a directory too, so update it together with Access.

## Upgrading private verification clients

Upgrade every relay that reads Access replies before a server starts including directory evidence. Rebuild bundled clients and drain old instances. For rollback, stop sending the fields and drain outstanding replies before restoring an older client. An older strict reader can reject a successful reply after Access has consumed a tools key. Treat that upload as uncertain and never repeat it.

The private client accepts replies to `verify`, `verifyTools` and `consumeTools` with either both fields or neither. `directoryRevision` is a nonnegative safe integer and `directoryHistory` is an opaque string of 64 lowercase hexadecimal characters. A partial or malformed pair, unexpected fields or any directory evidence on a session reply makes verification unavailable. The server supplies the pair on tools replies. For inference it omits both fields if including them would push an otherwise complete reply over 16 KiB. It refuses an oversized tools reply before consuming the grant. A change of directory contents, store instance or observed external row version invalidates prior continuity. A write that rolls back, or whose outcome is unknown but did not commit, keeps it. Each Access process starts its own history, so a restart always breaks continuity: a consumer that keeps people apart across histories counts those seen before and after a restart separately, and a reporting period that spans a restart may fall short of what it needs to publish.

Use the pair only for private continuity checks. It grants no permissions. Missing evidence leaves continuity unknown. Never substitute values from another request or include these fields in logs, traces, reports, public responses or provider requests.

## Provisioning

The separate listener supports SCIM 2.0 core `/scim/v2/Users` and `/scim/v2/Groups` with bearer authentication. Use POST, GET, PUT, PATCH and DELETE. Supply the core schema. A user needs an immutable `externalId`, `userName` and boolean `active`. The external ID must equal the issuer's subject exactly and never changes. A `PUT` may leave it out, which keeps the stored one. A different one is refused with 400. A group needs `displayName` and can have an immutable `externalId` and `members` containing user `value` IDs. A user's name never grants access. A group's name does only where the policy [names it](#name-a-group). Use equality filters on IDs or names, `startIndex` and `count` (up to 200). Patch supports core name, active and member operations, including filtered member removal.

A request that says nothing about members never removes any. Creating a group without `members` creates an empty one. A `PUT` on a group without `members` is refused with 400, because emptying the group would end its members' keys and keeping them could leave somebody access they should lose. Send an empty list to empty the group. A group's external ID can be neither added, changed nor dropped later. `id` in a `PUT` on a person or a group, or in a `replace` on a group, must be its own.

A `PUT` on a person has to say whether they are `active`, as `true` or `false`. Without it Access answers 400 and changes nothing: assuming `true` could bring back somebody who left, and assuming `false` would end somebody's keys. Access stores the external ID, the user name and the status of a person. It leaves out other profile fields that come with a `POST` or `PUT`, and its reply shows what it kept. A `PATCH` of anything else is refused.

The requests in [Okta's SCIM 2.0 guide](https://developer.okta.com/docs/api/openapi/okta-scim/guides/scim-20/) work as documented there, as long as an `id` in a `PUT` is the one in its address. The guide's sample `PUT` for renaming a group shows two different ones. Access refuses its second sample for creating a user, which has no `externalId`. Leave password sync off: Access keeps no passwords, refuses one in a `PATCH` and drops one in a `PUT`.

### When somebody leaves

`active: false` ends a person's sessions and keys in the same transaction, by `PUT` and by `PATCH`. A running request ends at its next check. `active: true` lets them sign in again and brings no old session or key back. In Okta:

- Turn on **Create Users**, **Update User Attributes** and **Deactivate Users** under **Provisioning**, **To App**. Without the last one Okta sends nothing when a person is taken off the app.
- A custom app made with the App Integration Wizard sends every change as `PUT`. An app from the catalogue changes the status with `PATCH` and the rest with `PUT`. Both work.
- **Suspending a person in Okta sends nothing.** Take them off the app or deactivate them.
- Okta documents an automatic retry only for a 429. Any other failure shows up in its Admin Console and leaves the person their access, for up to 90 days with a session or a long-lived key they already hold. Repeat it there, or send the `PATCH` yourself with the provisioning bearer, then read the person back and check for `"active": false`. Revoking single keys is not enough, because their session can issue new ones.
- **Before a user name goes to another person or a new account, delete the old record** with `DELETE /scim/v2/Users/{id}`. Okta looks people up by user name, so assigning the new one finds the record of the former one. If Okta then sends no `externalId`, Access takes it for the former person coming back: they can sign in again if their account at the issuer still works, and the new person cannot. Access cannot tell the two apart. With another `externalId` it answers 400.

Nested groups, profile extensions, bulk, sorting and arbitrary filters are outside this profile.

Device sign-in proves who the person is. Provisioning determines their groups. To assign a team, [map a group](#name-a-group) in `policy.teams` and push the User's Access `id` as the member's `value`. A transfer can briefly leave the person in both groups or neither. Access permits inference only for an active user with exactly one distinct mapped team. Multiple groups mapped to that same team count once.

A committed group membership change takes effect without a restart, even when the group mappings stay the same. The change, deletion or deactivation permanently revokes that person's sessions and keys in the same transaction. After transfer or reactivation, sign in again and issue a new key. Changing the mappings themselves requires a policy restart.

For requests authenticated by Access, take the team from the result of `verify` at dispatch. It checks the local directory without contacting the identity provider. Keep that team with the turn so a later transfer cannot move past usage. Never infer membership from a header, display name or key hash. Keep caller and credential identifiers out of team usage, including hashes. A refused or unavailable check must stop the request without falling back to personal access.

## Gateway association

For a gateway that authenticates inference with Access, create `accessProvider(port, token)` from `access/gateway-provider` once per active writer generation. If only the pool and owner ID are available, run `accessProviderForOwner(port, pool, owner)` with the private writer to look up that generation. Wrap driver acquisition and cleanup too with `.pipe(Effect.provide(driver), privateSql)` from `iii-effect-adapters/private-sql`. Replace the provider on writer replacement. A failed lookup means unavailable. Leave personal installations without a provider unchanged.

Call `verdict({ value: Redacted.make(key) }, signal)` on the verified request path. Only `Team` supplies a team and a redacted binding. Compare the team and unwrapped binding on recheck, then discard the binding. Never log or persist it. Each check verifies the key again and counts against the static key limit when applicable. Handle `Denied`, `RateLimited` and `Unavailable` as refusals. This provider never classifies a credential as personal. Select the provider in trusted server configuration, never by the shape of a key.

## Storage and reporting

Access does not retry writes. A lost database acknowledgement can leave an operation committed. On a direct Access reply of HTTP 500 with `outcome_unknown`, or a managed exchange reply of HTTP 502 with `outcome_unknown`, check key metadata and the audit record before repeating a change. For SCIM, read the resource again first.

For a SCIM edit or credential change, Access can report a refusal when the transaction body failed and rolled back or PostgreSQL explicitly rejected the commit. An acknowledged commit can preserve the original reply if only local cleanup failed. A timeout, cancellation or lost commit reply still leaves the caller without confirmation. A refused session write can still spend a device handle or administrator code. Start a fresh sign-in and never resubmit the code. Check the private audit for a possibly issued session. The key list excludes sessions.

Only trust a refusal from the operation that made the decision. A generic HTTP 503 cannot establish what happened to a submitted write. The private client still treats an unexpected reply after sending a revocation or a tools claim as unconfirmed. Never replay a drained batch.

This worker targets small directories. One locked PostgreSQL row serializes changes and verification. It stores directory data, random key digests and rate counters. The separate `access_audit` table records actor, action, target and time for directory changes, issuance, rotation, key listing, revocation and policy changes. Restrict both tables to trusted operators.

Ledger calls `access::enrollment::daily` through the `dailyEnrollment` contract from `access/contracts`. Access uses its own PostgreSQL role. Ledger needs no table grants. The lower-level `enrollment({from,to})` query in `access/queries` returns raw change intervals without suppression. Keep it private.

### Daily enrollment

Supply `windows`, an array of 1–192 local days in chronological order. Each has `from` (inclusive) and `to` (exclusive) in integer Unix milliseconds. Both endpoints must fall on a 15-minute step (a multiple of 900,000). Local midnights in all current time zones meet this rule. Some historical offsets, including Monrovia in 1971, do not. Access refuses those windows with `invalid_range`.

Windows may have gaps but cannot overlap. Ledger determines local midnight in its reporting zone for each date. Access checks that each window lasts 23–25 hours, including both limits. It cannot check the caller's time zone or whether an endpoint really is midnight.

The response includes `verified: true` and `days` in request order. Each entry contains only `from`, `to` and `total`, the pool headcount immediately before `to`. Access counts every active person with exactly one distinct mapped team, including people with no usage. Multiple groups mapped to that team, keys and sessions count once. A transfer leaves the pool total unchanged if the person has one team at close. An unresolved overlap between different teams counts in neither. Additions count if still enrolled at close. Removal or deactivation before close excludes the person. A change exactly at `to` belongs to the next day.

Access deliberately omits per-team headcounts and team names. Serving a breakdown would first require authenticated worker identity. The exact pool total includes small teams. In a one-team pool it reveals that team's size. A change between days reveals a net gain or loss of members. Repeated reads with shifted endpoints can narrow a headcount change to a 15-minute step and no finer.

Access records each mapped team's first count, including zero, and subsequent changes. A quiet day carries the last count forward. A team added later contributes only after its first observation. A close with no earlier observation returns `total: null`, including when no team has ever been mapped. Null never counts as zero.

Access stores a checksum of all enrollment changes in the directory document. Initialization and directory revisions check it under the directory lock before updating the rows and checksum together. A read checks both in one database snapshot. A missing or mismatched checksum, or a future close, fails the entire read with `incomplete_history`. The failure leaves sign-in and key verification available.

**Older databases and restores.** An empty store can start tracking. Existing changes without a checksum cannot prove their history. Access marks them `unverified` so backups can still protect credentials and revocations. Restoring such a backup keeps usage unavailable. Edits and restarts cannot repair it. Check the reporting clock and compare any restored database with the latest independent signed evidence using the [restore check](https://github.com/JustYannicc/iii-workers/tree/main/packages/pool-restore). A local checksum cannot detect a rollback of the entire database.

Update Access, Ledger, Gateway and the restore tools together. Older restore tools reject the new directory field. Older Gateways reject periods with new fields.

**Restart tracking only on an unverified store.** A pre-checksum store, damage or a defect can leave history unverifiable. Resolve the cause and confirm the current directory is intact. Follow the [recovery guide](https://github.com/JustYannicc/iii-workers/blob/main/examples/pool-runtime/managed/release.md#6-recover-unverified-enrollment-history) to run `pools admin rebaseline-enrollment`. It records fresh counts and the administrator in one transaction. The latest `enrollment.rebaseline` audit time is part of the checksum. Every window starting before that instant returns `total: null`, including the day of a mid-day reset. No earlier count carries forward. Only complete local days starting at or after that instant can contribute to Usage. The command refuses an already verified store and never runs automatically. Never add an earlier zero or recompute a checksum to bless surviving rows.

- Old Access with new Ledger gives usage unavailable because the response lacks `verified: true`.
- New Access with old Ledger gives usage unavailable on a young pool because the old reader requires numeric totals throughout.

Empty, unsorted, overlapping or invalid windows fail with `invalid_range`. More than 192 windows fail with `range_too_long`. Missing configuration, lease loss and database failures return `unavailable`.

## Private readiness

Before admission, call `accessClient(port).ready(expected, signal?)` with the pool writer’s active `{pool, owner, generation}`. In the managed layout, Pools binds its Access client to that generation. The verifier's loopback `GET /internal/ready` binds a fresh random challenge to that tuple and port. The response cannot satisfy a later challenge. No credential or raw lease fields cross the connection. Both sides disable caching.

A probe reads the directory without taking its write lock and checks the startup lease against the writer. A missing listener, invalid response, lost lease or database outage returns false. The client deadline is one second or an earlier caller abort. Keep process liveness independent. Readiness never replaces key or session verification and cannot authenticate a caller.

## Functions

- `access::status` checks the current lease and directory. It takes no arguments and reports `ready`.
- `access::enrollment::daily` reads the pool headcount at the close of each supplied day.

## Permissions

Agents may check readiness. The daily read is internal and denied to agents. The handler accepts only calls the engine attributes to `ledger`. It refuses the console, unnamed calls and other workers. The connection name narrows routing by convention. It authenticates nothing, so Access limits the response to what any worker on the engine may see. Function payload tracing is disabled. No engine function accepts credentials, makes grants or manages keys.

## Verification

Run `pnpm --filter access test`. For the database and restart test, start a worktree scratch engine with `pnpm engine` and provide an empty disposable PostgreSQL database on a random loopback port. Start that server with `log_statement=all`, `log_parameter_max_length=0` and `log_min_duration_statement=-1`, its standard error written straight to a file (`pg_ctl -l <file>`). From this worker's folder run `pnpm exec node live/access.ts` with `ACCESS_TEST_PORT` and `ACCESS_TEST_PASSWORD` for the disposable default database and role, and `ACCESS_TEST_STATEMENT_LOG` naming that log by its absolute path: the test counts, between marker statements, that each verification takes the locked directory read once and sends nothing to the identity provider. The test starts its own HTTPS issuer using OpenSSL and leaves tables in the disposable database.
