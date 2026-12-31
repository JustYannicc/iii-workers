# onepassword

Keeps the values of iii's [`secrets`](https://github.com/iii-hq/workers/tree/main/secrets) worker in 1Password. With `secrets` set to use it as its backend, each new vault secret's value becomes one item in a 1Password vault, reached as a service account or through a [1Password Connect server](#through-a-connect-server); `secrets` keeps the record (name, consumers, fingerprint) and this worker's reference to the item. Only the worker named `secrets` in its own namespace may call the three storage functions.

It can also offer a person's website logins, from a vault of their own, to a `browser` worker that has a sign-in picker: see [Website logins](#website-logins). To use the logins where they are, private vault included, see [`onepassword-app`](https://github.com/JustYannicc/iii-workers/tree/main/workers/onepassword-app).

## Install

```sh
iii call compose::add worker=onepassword
```

It needs `secrets` with worker backends (`backend: {provider: worker, …}`), and a 1Password service account, or a 1Password Connect server and its token, allowed to read and write one vault. The optional `onepassword::items` check also requires a `secrets` worker that provides `secrets::backend-references`.

The worker declares its display name and the `vault` field of its settings to Connections. Connect checks availability through `onepassword::status` without requesting a fresh lookup. This can use cached status or look up vault metadata. It reads no items. Whether the secrets worker uses 1Password for new keys is a separate question answered by `connect::keeper::status`.

## Quickstart

1. In 1Password, create a vault for the secrets and a service account that may read, create and delete items in it. Give the worker the token in its environment as `OP_SERVICE_ACCOUNT_TOKEN`, or in a file only the worker's user can read, named by `OP_SERVICE_ACCOUNT_TOKEN_FILE`: never in a file in the project.
2. Name the vault in the worker's settings (entry `default-onepassword` in the default Compose namespace (`onepassword` when started directly)):

   ```sh
   iii call configuration::set --json '{"id":"default-onepassword","value":{"vault":"iii secrets"}}'
   ```

3. Check that the worker reaches it:

   ```sh
   iii call onepassword::status
   # { "token": true, "vault": true, "reachable": true, "reason": "ok" }
   ```

4. Point `secrets` at it, in its settings entry (`secrets`, or `<namespace>-secrets` under Compose):

   ```yaml
   backend:
     provider: worker
     worker: onepassword
   ```

From then on `secrets::set` on a new name stores its value as a 1Password item, and `secrets::resolve` reads it from there. Secrets created before stay where they are.

## Configuration

Entry `default-onepassword` in the default Compose namespace (`onepassword` when started directly). A change applies on the next call, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `vault` | empty | The vault new items go to, by name or id. Required. Items are read and deleted only in this vault: a reference into any other is refused, so changing it strands the items made before until it is changed back. The vault it names is remembered for 10 minutes, so a put does not list vaults each time |
| `logins_vault` | empty | The vault with the person's website logins, by name or id. Empty: none are offered. Whoever can read this worker's token can read that vault, so keep it to ordinary websites. Use another vault than `vault`: items this worker keeps for `secrets` are never offered, wherever they are |
| `offer_keys` | off | Agents may find the keys a person put in `vault` themselves by name, and have one connected: see [Your own keys](#your-own-keys) |
| `copy_keys` | off | Beside `offer_keys`, which has to be on too: agents may have any of those keys copied for the GitHub worker, whatever service it is for. That worker asks you before it stores one at GitHub: see [Your own keys](#your-own-keys) |

| Environment | What it is |
| --- | --- |
| `OP_SERVICE_ACCOUNT_TOKEN` | The 1Password service account token. Never a setting, and never a secret of `secrets`, whose values this worker keeps |
| `OP_SERVICE_ACCOUNT_TOKEN_FILE` | A file holding the token on its first line, used when `OP_SERVICE_ACCOUNT_TOKEN` is unset or blank, and only while no other user may read or replace it: a regular file, not a symbolic link, owned by this user with mode 600, in a folder this user owns and no one else may write to (`status` says `token_file_exposed` otherwise). It is read again on every call, so a token put there after the worker started is used on the next call, and a replaced one makes the worker sign in again with it. A token 1Password refuses (revoked, expired) is not kept: the call fails with `BACKEND_AUTH_FAILED`, and the next one signs in again with whatever token is there by then |
| `OP_CONNECT_HOST` | The address of a 1Password Connect server, such as `http://127.0.0.1:8080`. Set, every request goes through it and none as the service account ([Through a Connect server](#through-a-connect-server)). Unset or blank, the worker is a service account. Read once, at start |
| `OP_CONNECT_TOKEN` | The Connect server's access token. Used only with `OP_CONNECT_HOST` |
| `OP_LOGINS_TOKEN`, `OP_LOGINS_TOKEN_FILE` | The token used for `logins_vault` alone: a Connect token with `OP_CONNECT_HOST` set, a service account token without. Give it read access to that vault and nothing else. When both are unset the worker's other token is used, which then has to reach that vault as well. One that is set and cannot be used is an error, never replaced by the other token. The file has the same rules as `OP_CONNECT_TOKEN_FILE` |
| `OP_LOGINS_TELL` | `yes`: a password or a one-time code of `logins_vault` is handed out only after `notify` confirmed that the person was told ([Telling them first](#telling-them-first)). Unset or `no`: nobody is told. Anything else counts as `yes`. Read once, at start |
| `OP_KEEPER_SOCKET` | The Unix socket of a program that keeps the website logins itself ([Logins with a keeper](#logins-with-a-keeper)). Unset, or while nothing is there or it has no key: the logins come from `logins_vault` as without it |
| `OP_CONNECT_TOKEN_FILE` | A file holding the Connect token on its first line, used when `OP_CONNECT_TOKEN` is unset or blank, under the same rules as `OP_SERVICE_ACCOUNT_TOKEN_FILE`: this user's own, mode 600, read again on every call |

The worker sets `III_DISABLE_TRACE_PAYLOADS=1` for its own process, whatever the environment says, so the SDK never copies a value into the engine's traces.

## Functions

| Function | Does | Answers |
| --- | --- | --- |
| `onepassword::secrets::put` | Stores `{name, value}` as a new item, always: a rotation in `secrets` is a new item, and the old one is deleted once `secrets` has saved the switch | `{reference}` |
| `onepassword::secrets::get` | Reads the value of the item at `reference` | `{value}` |
| `onepassword::secrets::delete` | Deletes the item at `reference` | `{deleted}`, false when it was gone |
| `onepassword::items` | Lists unreferenced items by default. Set `includeReferenced: true` for all owned items. Only `iii call` may ask | `{items: [{id, title, createdAt, updatedAt, referenced}]}` or `{error: {code, message}}` |
| `onepassword::status` | Whether a usable token is there, a vault is configured, and that vault is reachable. After 12 seconds without an answer it says `unreachable`, or `connect_server_unreachable`, by itself. The vault's answer is reused until 15 seconds after it was asked for, so polling it does not cost a 1Password request each time. It is remembered by a hash of the token and the `vault` setting, so a new token or setting is asked about at once, and forgotten when 1Password refuses the token on a call for a secret, a key or a status, or refuses the vault or no longer finds it when it is looked up. `{"fresh": true}` asks 1Password again now, past both that answer and the vault remembered until 10 minutes after it was looked up (whoever asks in the last of them has it looked up again beside, without waiting), for one 1Password request, at most once every 30 seconds as a service account and every time through a Connect server. As a service account all status calls together ask at most [20 times at once and then once every five minutes](#how-often-a-status-asks). During a read cooldown both forms report `rate_limited` and a fresh call gives the time of the refusal in `checked_at` | `{token, vault, reachable, reason}`, `checked_at` with `fresh`, `checked_at` and `next_check_at` when the last answer is repeated, and `through: "connect_server"` with `OP_CONNECT_HOST` set |
| `onepassword::caller-check` | Proves the `secrets` worker refuses a worker that is not one of its managers: asks `secrets::access` to share the reserved name `IIIVERIFY_CALLER_CHECK_PROBE`, which no secret has, and reports the answer. A `secrets` with caller checks refuses; a `secrets` without this check answers `SECRET_NOT_FOUND`. Nothing is written either way, and nothing is tried while that name exists | `{refused, code}` |
| `onepassword::round-trip` | Proves the whole path end to end, as a worker of its own: creates a probe secret under a name of the run's own (`IIIVERIFY_ONEPASSWORD_ROUND_TRIP_` and a random part) with itself as its only reader, checks the record says this worker keeps it, reads it back, rotates it, reads it again, deletes it, and waits until every 1Password item made for it is gone. A run that fails part way deletes the probe it made before it answers, and touches no other secret: a probe an interrupted run left stays, under its own name, for a person to delete. Each run spends about six 1Password requests, so only `iii call` runs it (a caller the engine names `iii-cli:…`, as the CLI registers by default; anything else answers step `caller`, code `CALLER_REFUSED`), one run at a time (step `busy` while another runs). The name is a claim, as every worker name is: this keeps honest workers and agents from spending the account's requests, not a process that registers as the CLI. Never a value | `{ok, step, itemsLeft, code?}` |
| `onepassword::keys::list` | The API Credential and Password items of `vault` this worker did not make. Only connect may ask, and only with `offer_keys` on. With `without_keys: true` it says only what is on, and 1Password is not asked | `{keys: [{id, title, websites}], copies?}`, never a value; `copies: true` only with `copy_keys` on |
| `onepassword::keys::release` | The key in the item `id`, read again, with what the item says of itself now. Only connect may ask, and only with `offer_keys` on; with `for: "copy"`, only with `copy_keys` on as well | `{title, value, websites}` |
| `onepassword::logins::find` | The logins of `logins_vault` whose item names the site at `{origin}` | `{logins: [{id, title, username?, parts, sign_in_with?}]}`, never a password or a code |
| `onepassword::logins::release` | The asked `parts` (`username`, `password`, `code`) of the login `id`, for the form at `{origin}`. The item is read again and must still name that site | `{username?, password?, code?}`; `code` is the current one, never its seed |

The first three are the `secrets` worker's backend contract (see its README, "Worker backends"). They are registered `observable: false` and hidden from the engine's default listing. A failure is the reply `{"error": {"code", "message"}}`, with a fixed message that never quotes a value or what 1Password said:

| Code | Means |
| --- | --- |
| `SECRET_FORBIDDEN` | The caller is not the `secrets` worker of this namespace |
| `CALLER_LOOKUP_FAILED` | `engine::workers::info` failed, so the caller is unknown |
| `BACKEND_AUTH_FAILED` | No token is set (`OP_SERVICE_ACCOUNT_TOKEN`, or the file `OP_SERVICE_ACCOUNT_TOKEN_FILE` names; with `OP_CONNECT_HOST` set, `OP_CONNECT_TOKEN` or `OP_CONNECT_TOKEN_FILE`), or it was refused |
| `SECRET_NOT_FOUND` | No item at `reference`, or one this worker did not create |
| `REFERENCE_INVALID` | `reference` is not one this worker gave out |
| `VALUE_MISSING` | The item has no `password` field |
| `VAULT_NOT_SET`, `VAULT_NOT_FOUND`, `VAULT_AMBIGUOUS` | The `vault` setting is empty, names no vault the service account sees, or names more than one (set its id) |
| `PERMISSION_DENIED`, `RATE_LIMITED`, `ONEPASSWORD_UNAVAILABLE` | The service account may not do this, has hit 1Password's rate limit, or 1Password failed otherwise. The message tells an answer this worker does not know from no answer. Through a Connect server `ONEPASSWORD_UNAVAILABLE` means that server did not answer, answered with an error, or has an address that may not be used, and the message says which |
| `ONEPASSWORD_NOT_SYNCED`, `ONEPASSWORD_CREATE_UNCONFIRMED` | Only through a Connect server, for a new item: it did not read back in time and is being removed, or the server gave no clear answer and it may exist |

`status` gives the same causes as `reason`: `ok`, `token_missing`, `token_file_exposed`, `vault_not_set`, `auth_failed`, `vault_not_found`, `vault_ambiguous`, `permission_denied`, `rate_limited`, `unreachable` or `not_understood`, and through a Connect server also `connect_server_address_invalid` or `connect_server_unreachable`. It names no item and no value, and anyone may call it.

`not_understood` means that 1Password answered and this worker does not know the words. It is most likely a refusal, so check the token and its access to the vault at 1Password. `unreachable` is left for what is no answer: no connection, no reply in time, or an error of 1Password's own servers. The worker tells the two apart by the texts that 1Password's client 0.5.0 gave for made-up answers, and by those found in the client itself. The text is never passed on or logged. As with `unreachable`, a vault that was found less than 10 minutes ago still counts: a `fresh` look can say `not_understood` while a plain one says `ok` until then.

## Writes and limits

[1Password limits service accounts](https://developer.1password.com/docs/service-accounts/rate-limits/) by reads and writes separately per token each hour, and by total requests per account each day. As a service account or through a Connect server, this worker allows up to four reads and one write in flight for secrets, and up to four more reads for [website logins](#website-logins); through a Connect server, looking for a new item and removing one that did not show come on top. An ordinary read waits up to four seconds for a free slot. If other reads finish during that wait, it can wait up to eight seconds in total, the default backend timeout in `secrets`. When the wait expires it returns `ONEPASSWORD_UNAVAILABLE` without reaching the SDK. After a rate refusal, calls against that budget return `RATE_LIMITED` locally. A limit during sign-in or an explicit daily limit pauses both budgets. A write that needs a vault lookup or ownership check can still fail during a read limit. A failed cleanup can leave an unreferenced item.

The SDK has no structured reset time. When its error includes the documented retry interval, the worker uses it, bounded to 30 seconds through 24 hours. A generic rate refusal pauses the affected operation for one minute, doubling on repeated limits up to one hour. The first new request after the wait checks for recovery. If the check fails locally or times out, the next request can check again without losing the accumulated backoff. A check still pending after one minute keeps its SDK slot, but another free slot may check for recovery. The worker never starts a second concurrent write. The worker never replays a rate-limited write or serves a saved secret value. Cooldowns live in this process and follow the current token across vault changes. Restarting the worker or replacing the token clears them. A call still waiting to use the previous token fails with `ONEPASSWORD_UNAVAILABLE`.

1Password also refuses simultaneous writes to one vault ("data conflict occurred on the server"; with the SDK 0.5, three of four simultaneous creates failed). The worker therefore creates and deletes items one at a time, and a write that still meets a conflict, from another client writing the vault, is tried again up to three times, 250 ms later each time. After that the call answers `ONEPASSWORD_UNAVAILABLE`. If cleanup fails, check the backend call’s wide event and verify in the private vault whether the item remains. The packaged managed supervisor discards service logs.

### How often a status asks

As a service account, all calls of `onepassword::status` together ask 1Password at most 20 times at once, and then once every five minutes, whoever calls. An answer the worker still remembers costs none of these. Calls for secrets, keys and website logins do not count and never wait for a status, and what they hear counts for it: after a secret was read, a status says `ok` again without asking.

When no request is left, the status repeats the last answer, `ok` or not, and says so: `checked_at` is when 1Password was really asked, and `next_check_at` is from when on a status asks again. **An answer with `next_check_at` is not from now.** To know how 1Password is, call again after that time. A caller that reads only `reachable` or `reason` can go on showing an old answer until then. The first status after a start of the worker, with a new token or for another vault always asks, except after 20 changes of the `vault` setting with one token. If nothing was heard yet for the token and vault, it says `unreachable` without `checked_at`.

## Through a Connect server

[1Password limits a service account's requests](https://developer.1password.com/docs/service-accounts/rate-limits/) by the day, and every restart of the secrets worker reads each secret again. A [1Password Connect server](https://developer.1password.com/docs/connect/) you run keeps its own copy of the vaults its token reaches and answers reads from it, outside those limits. Set `OP_CONNECT_HOST` and one of the token variables. Vault and item ids are the same either way, so the references `secrets` holds keep working when you switch, in both directions.

- **Never a fallback.** While `OP_CONNECT_HOST` is set the service account's token is not read, even when the Connect server is down or refuses: calls fail with `ONEPASSWORD_UNAVAILABLE` or `BACKEND_AUTH_FAILED`, and `status` says `connect_server_unreachable` or `auth_failed`. To go back, unset it and restart the worker. The worker starts whether or not the Connect server answers.
- **Address.** An origin only, over https, or over plain http to this machine (`127.0.0.1`, `[::1]`, `localhost`): the token and every value travel in the request.
- **New items.** The server shows a new item only after it has synced it, usually within half a second. A new secret is stored once its item reads back, within 5 seconds from when `secrets` asked for it, the vault lookup and every wait included. One whose turn comes with less than a second left is not sent, and answers `ONEPASSWORD_UNAVAILABLE`. An item that does not read back is refused with `ONEPASSWORD_NOT_SYNCED`, so `secrets` keeps the value it had, and the worker removes the item in the background for up to a minute. That is a wide event of its own, `onepassword::secrets::put#clean-up`, with a warning when the removal cannot be confirmed or the worker stops first. A create the server gave no clear answer to is never sent again and answers `ONEPASSWORD_CREATE_UNCONFIRMED`. In both cases `onepassword::items` shows an item that was left.
- **Many at once.** Creates are sent one at a time, each taking a few tenths of a second. In a burst of more than about ten, those whose turn comes too late are refused as above and can be tried again.
- **Deleted items.** The server still answers a deleted item for about as long. The worker treats one it deleted as gone at once. An item the server does not have counts as deleted only while the server shows the item's vault.
- **No answer.** A request gets 2.5 seconds, and a read or a delete that got no answer is sent up to twice more in that time, since a server that has just started may reset its first connections.
- **What `status` proves.** That the server answered and its token saw the vault, at most 15 seconds ago. The server answers from its copy, so `ok` does not prove that it reaches 1Password: a value changed there may be late, and a write may still fail.

## Website logins

A `browser` worker with a `login_provider` setting can suggest a login at a sign-in form and fill it when the person picks one; one without that setting never asks. It asks the worker the setting names, through `<worker>::logins::find` and `<worker>::logins::release`. This worker answers both from the Login items of one vault, and only when the `browser` worker of its own namespace asks. That is a check by name, with the same trust in worker names as the rest of this worker.

1. In 1Password, make a vault for these logins and put in the ones iii may use. Neither a Connect server nor a service account can be given the built-in Personal, Private or Employee vault, or the default Shared vault.
2. Give a token read access to that vault alone, as `OP_LOGINS_TOKEN_FILE`.
3. Set `logins_vault` to the vault's name.

**Which site a login is for.** The browser gives the origin it is showing, and the item's websites decide:

- Only https, or http on this machine for an item saved for http there.
- The same host and port as one of the item's websites.
- As a service account, 1Password's own setting for each website applies: "anywhere on website" covers its other hosts too, by the [Public Suffix List](https://publicsuffix.org), and "never" keeps the item off that host, whatever its other websites say.
- A Connect server does not report that setting. Every website then counts for its own host, with or without `www.`, **and one set to "never" is still offered on its own site**. Leave such an item out of the vault.

**Signed in with another account.** An item without a password is offered too, with empty `parts`: it is an account signed in with another one. 1Password's "sign in with" link cannot be read through a Connect server or the SDK, so for an item without a password, a line of its notes such as `Google, sam@example.com` or `Sign in with GitHub: @sam` is passed on as `sign_in_with`, to show as a reminder. Only the provider and an account written as an email address, an `@name` or words such as `this account` are passed on. The rest of a note never leaves this worker.

Each look at a sign-in form lists the vault and opens the items that fit, at most 20. As a service account, those requests count against the same daily limit as the secrets; through a Connect server they are free. They wait in a queue of their own, so they never hold up a secret.

A one-time code is 1Password's own as a service account, and made from the item's seed through a Connect server, each time it is asked for. Passkeys are not supported.

A failure is a reply with a code, as above: `LOGINS_FORBIDDEN` (not the browser worker), `PAGE_NOT_SAFE` (not https), `LOGIN_NOT_FOR_PAGE`, `LOGIN_PART_MISSING`, `LOGIN_NOT_TOLD`, `LOGINS_HELD_BACK`, with a keeper also `LOGIN_HELD_BACK`, `LOGIN_FOR_OTHER_ADDRESS`, `CODE_BEFORE_PASSWORD` and `KEEPER_AWAY`, or one of the vault and token codes.

### Logins with a keeper

A token for a vault with all of a person's logins shouldn't lie where every program of this worker's user can read it. With `OP_KEEPER_SOCKET` this worker has none: it asks a program that runs as another user, one question to a connection, one line of JSON each way.

| It asks | It is answered |
| --- | --- |
| `{"ask":"find","origin":"https://shop.example.com"}` | `{"logins":[{"id","title","username","parts","vault"}],"held":[{"title","why"}],"elsewhere":["title"]}` |
| `{"ask":"release","id","origin","parts"}` | the asked parts, such as `{"password":"…"}` |
| anything that fails | `{"error":{"code":"HELD_BACK"}}` |

- `held`: logins for the page the keeper doesn't hand out yet. `elsewhere`: logins saved for another address of the same site. With nothing to pick, the person is told which of the two it is, without a title.
- `message`, beside these or in an `error`: a sentence for the person, at most 400 characters, passed on as it is. Without one this worker says it in general words.
- With logins from more than one vault for a page, each title names its vault.
- **A keeper that is there and fails is a failure** (`KEEPER_AWAY`), never a reason to read the logins in another way. Only `NO_KEY`, or no socket at all, is.
- What may go where is the keeper's to decide. The limit of five logins an hour and `OP_LOGINS_TELL` concern the logins this worker reads itself.
- Such an answer never offers an account that signs in with another one.

### News of the keeper

With a keeper the worker looks every minute, by iii's `cron`, at what the keeper says of itself, and tells the person through [`notify`](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) what they should know without asking:

| It tells | When |
| --- | --- |
| A login left the keeper, and not for iii's browser | At once. A login they picked themselves is never told of |
| Something in the vault is no login, by title and category | At once, and taken back when it is out |
| A key for another vault was handed in, and turned away | Once |
| Logins for too many different addresses were asked for, so the keeper stopped | Once, when this worker meets it |
| 1Password or the keeper isn't reached | After half an hour, and taken back when it is again |
| How many logins are held back, and which | Once the number has stood still for half an hour, and again when it has passed 2, 4, 8, 16 and so on |

- Titles go into the notice's `details`, which a device never gets.
- To see something that doesn't belong in the vault on a day nobody signs in, the worker has the keeper look for a login for `example.com` every two hours. That lists the vault.
- What the worker asked for itself is kept in memory. After a restart it judges only what goes from then on, so a login that went to somebody else while it was away isn't told of; the keeper's own lines have it. What still lasts is told once more then, and the older notice stays.
- A login that goes to somebody else for the same host, in the same seconds as one the person picked, is taken for theirs. When the keeper's answer to theirs failed, that holds for two more minutes, since it may have been given all the same.
- Whoever can stand in for the `browser` worker is taken for it here too.

### Telling them first

The picker hands out a login only after the person's click. With `OP_LOGINS_TELL=yes` they also hear of each one, before it's used, through [`notify`](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify): "iii is signing in at example.com", and how to stop it.

- It is said at the moment of the release: the sign-in itself can still fail.
- When `notify` does not confirm within 3 seconds, the login is not used (`LOGIN_NOT_TOLD`) and the notice is taken back. So turn this on only where `notify` reaches the person.
- The notice names the site. The item's title goes into its `details`, which a device never gets. The username, the item's id and a value are in neither.
- A username alone is not told of: the list has shown it already.

**At most 5 different logins go within an hour,** told of or not. The next one is refused (`LOGINS_HELD_BACK`), and with `OP_LOGINS_TELL=yes` the person hears of that once an hour. The same login again counts once. It is kept in memory, so a restart begins anew.

## Your own keys

With `offer_keys` on, an agent can look for an API key you put in `vault` yourself and have a service connected with it, by name. It uses [connect](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect)'s `connect::vault-keys::find` and `connect::vault-keys::use`; this worker answers connect alone, by name, with the same trust in worker names as the rest of it.

- **Found:** active API Credential and Password items without the `iii-secret` tag. Never a Login item, a note, any other kind, or a secret `secrets` keeps here. No other vault is looked at.
- **The key** is the item's own `credential` field (API Credential) or `password` field (Password). An API Credential's `hostname` counts as one of its websites when it is a public address; a listing does not show it, so only `release` answers it. No other field leaves this worker.
- **Which service it may be connected to** is connect's to judge, from the item: name the service's website in it, or, without any website, call the item what the service is called (`Notes API key`).
- **What is connected is a copy:** connect keeps the key as a secret of its own. Changing or deleting your item later does not change what is connected.
- **Copied for the GitHub worker,** with `copy_keys` on as well (`connect::vault-keys::copy-for`): any of these keys, whatever its item names, for example to store it as a secret of a repository's workflows. It needs a GitHub worker with `github::actions-secret::set`, which asks you before it sends the key anywhere; connect makes no copy without it. Only that worker can read the copy, which goes once it was used, after a day, or at once when you turn either setting off. No other worker can get one. What is stored at GitHub by then stays there. Turn it on only where agents can't call `secrets::get` and `secrets::list`: iii's `secrets` worker shows a few characters of a longer value, up to six at the start and four at the end, to whoever may call them.

The token needs no more access than it has: these items are in the vault it already reads. Refusals are `KEYS_FORBIDDEN` (not the connect worker), `KEYS_NOT_OFFERED`, `COPIES_NOT_OFFERED`, `KEY_NOT_FOUND`, `VALUE_MISSING`, or one of the vault and token codes.

## Items left behind

An item can stay in the vault with no secret pointing at it:

- `secrets` or this worker stopped abruptly while a new item was being made, or `secrets` gave up waiting for it. The worker is not told that its caller has gone, so it logs such a create as done.
- The item of a rotated or deleted secret could not be removed, for example during a rate limit.

Both can happen as a service account and through a Connect server. `iii call onepassword::items` shows candidates: this worker's items in the configured vault that no current secret of this installation references. Being listed does not prove that an item is unused. Another installation or namespace that keeps its secrets in the same vault has its live items listed here too, and a write may still be under way. Find out what an item belongs to before you remove it. Items in a vault set earlier are not shown; [Items](#items) says what else can be missing.

## Items

Neither token is ever kept in a `secrets` store whose backend is this worker: it would be stored in the vault it unlocks. Each comes from this worker's environment or a token file only.

Each secret is a Password item titled with the secret's name, its value in the item's concealed `password` field, tagged `iii-secret`, with a note saying `secrets` keeps it. The reference `secrets` stores is `<vault id>/<item id>`. For `secrets` the worker reads and deletes only items that carry the tag, and never writes over one, so a reference cannot reach another item the service account sees. It never changes or deletes an item you made. Editing the value in 1Password works (the next `secrets::resolve` returns it), but `secrets` fingerprints the value it stored, so change values through `secrets::set`.

Run `iii call onepassword::items` as the owner. It reads only active and archived item overviews in the configured vault, keeps those tagged `iii-secret` and compares vault and item ids with `secrets::backend-references`. Times are milliseconds since the Unix epoch. Two items with the same title may have different references. A write may still be committing, so an unreferenced item warrants investigation only. Nothing is deleted.

A Connect server's listing does not say whether an item is archived, and 1Password does not document whether archived items are in it. Through a Connect server, an archived item may therefore be missing: look in the vault's archive in 1Password before you conclude that none is left.

The call is internal and refuses observers. It requires the CLI's default registered name `iii-cli:call` (`CALLER_REFUSED` otherwise), with the same trust in worker names as the round trip. A missing or failed index read returns `INDEX_UNAVAILABLE` and a malformed reference returns `REFERENCE_INVALID`. Treat either as an unknown result.

## Permissions

Agents may call `onepassword::status`. They may not list items. The three backend functions are denied to agents, and refuse every caller but `secrets` anyway; `onepassword::logins::*` are denied to them too, and refuse every caller but `browser`; `onepassword::keys::*` likewise, for every caller but `connect`; `onepassword::on-config-change` only re-reads the settings.

## Observability

Each backend call adds its operation (`put`, `get` or `delete`) and outcome to the wide event, under `backend`: the engine's logs would print a field named `secret` as `[REDACTED]`. A successful call records `created`, `read` or `deleted` as a boolean. A refusal records only a fixed error code alongside the operation, even when the caller is unknown. The worker leaves secret names, values, item references and SDK error messages and class names out of these fields. The usual iii invocation and caller metadata still applies.

A call for your own keys adds, under `keys`, its operation, a count or a refusal's code, and never a title, a website or a value.

A call for website logins adds, under `logins`, its operation, a count or a refusal's code. It never adds a site, a title, a username or a value.
