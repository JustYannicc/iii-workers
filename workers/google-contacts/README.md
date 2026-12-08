# google-contacts

The people a person keeps in Google Contacts as functions on the engine, for any Google account connected through [`signalbox-connect`](../connect): find someone by name, email address or phone number across every connected Google account; read, list, create, change and delete saved contacts and their photos; manage contact groups (labels) and who is in them; list other contacts and save one; and search the Workspace directory of a person's organization. It works through Google's People API.

iii ships no people layer: no stock worker reads an address book. [docs/upstream.md](../../docs/upstream.md#layers-a-service-plugs-into) proposes one, a stock `contacts` worker with `contacts-<provider>` backends offering the same search, get, list and changes. Until it exists, this worker answers under its own name, `google-contacts::`, so it never takes the ids a stock `contacts` worker would use.

Contacts is a service of the Google suite. One Google sign-in serves it, [Gmail](../gmail), [Google Drive](../google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token and has no settings.

## Connect an account

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once (connect's README, "An OAuth app for a suite") and enables the **People API** in its Google Cloud project. After that, a person opens `<public_url>/connect`, ticks Google Contacts under **Google**, presses **Connect Google** and agrees at Google. An account that already has Gmail or Drive shows **Turn on Google Contacts** instead.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-contacts","account":"work"}'   # the link to open
```

It asks Google for three scopes. Each was checked on its method's page in the [People API reference](https://developers.google.com/people/api/rest):

| Scope | For |
| --- | --- |
| `https://www.googleapis.com/auth/contacts` | Saved contacts and contact groups: read and change (it includes `contacts.readonly`) |
| `https://www.googleapis.com/auth/contacts.other.readonly` | Other contacts, people the person exchanged mail with but never saved: search, list, copy into saved contacts. `contacts` does not cover them |
| `https://www.googleapis.com/auth/directory.readonly` | The Workspace directory of the person's organization. A personal Google account has none: its directory functions answer with Google's refusal |

An account connected when this worker asked for read-only scopes signs in again once to turn the new ones on.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it; `google-contacts::people::search` asks every connected account with Contacts turned on unless one is named.

| Function | Does |
| --- | --- |
| `google-contacts::people::search` | People whose name, email address, phone number or (saved contacts only) organization starts with the query, in saved contacts and other contacts, per account |
| `google-contacts::people::get` | One saved contact or directory person: names, email addresses, phone numbers, organizations, photo, postal addresses, birthdays, notes (plain text or HTML, as `content_type` says) and the contact's `etag` |
| `google-contacts::people::get-many` | Up to 200 people at once, with the names Google refused under `missing` |
| `google-contacts::people::list` | Saved contacts, a page at a time, in an order of choice |
| `google-contacts::people::create` | Saves a new contact |
| `google-contacts::people::create-many` | Saves up to 200 new contacts in one request |
| `google-contacts::people::update` | Changes a saved contact; each field given replaces that whole field |
| `google-contacts::people::update-many` | Changes up to 200 saved contacts in one request |
| `google-contacts::people::delete` | Deletes a saved contact |
| `google-contacts::people::delete-many` | Deletes up to 500 saved contacts in one request |
| `google-contacts::photos::update` | Sets a saved contact's photo from base64 image bytes |
| `google-contacts::photos::delete` | Removes a saved contact's photo |
| `google-contacts::groups::list` | Contact groups (labels), the person's own and Google's system groups, with member counts |
| `google-contacts::groups::get` | One group and its members' resource names |
| `google-contacts::groups::get-many` | Up to 200 groups at once |
| `google-contacts::groups::create` | Creates a group |
| `google-contacts::groups::update` | Renames a group the person made |
| `google-contacts::groups::delete` | Deletes a group, and its contacts with it only when asked |
| `google-contacts::group-members::modify` | Adds contacts to a group and removes others |
| `google-contacts::other-contacts::list` | Other contacts, a page at a time |
| `google-contacts::other-contacts::copy` | Saves an other contact as a contact |
| `google-contacts::directory::search` | People of the Workspace directory by the start of a name, email address or phone number |
| `google-contacts::directory::list` | The Workspace directory, a page at a time |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter google-contacts dev
pnpm call google-contacts::people::search '{"query":"ada"}'
pnpm call google-contacts::people::get '{"resource_name":"<people/c… from the search>"}'
pnpm call google-contacts::people::list '{"sort":"last_name","limit":50}'
pnpm call google-contacts::people::create '{"name":{"given":"Ada","family":"Lovelace"},"emails":[{"value":"ada@example.com"}]}'
pnpm call google-contacts::people::update '{"resource_name":"people/c…","etag":"<etag from get>","phones":[{"value":"+1 555 0100","type":"mobile"}]}'
```

### How a change works

- **A field given replaces all of it.** `emails` replaces every email address, `name` the whole name; a field left out is not touched. `birthday: null` and `notes: null` remove them.
- **Guarded by the etag.** `google-contacts::people::get` answers the contact's `etag`. Pass it to `update` or `update-many`, and the change is refused with `Changed` when the contact changed since, with nothing written. Without an etag the change is laid over the contact as it is when the worker reads it, just before writing. Groups work the same way with `google-contacts::groups::update`.
- **One read before each update.** Google wants a change to carry the contact's sources and etag, so an update reads the contact first and sends it back with the change, as Google's own samples do. `update-many` reads each contact (eight at a time) and sends one request; a contact that does not change a field another one changes gets it back as read.
- **One at a time.** Google asks that changes for one person be sent one after another, not at once. The worker sends each call's change in one request; callers should not run several changes for the same account in parallel.
- **Reading many.** Google's `people:batchGet` and `contactGroups:batchGet` take the names as a repeated query parameter, which connect cannot send yet, so `get-many` reads each one on its own, eight at a time.

### How a search works

A search asks both of Google's searches for each account: `people:searchContacts` for saved contacts and `otherContacts:search` for other contacts. Each person in the answer carries its `account`, its `source` (`contacts` or `other_contacts`) and its `resource_name`. Results are listed per account, saved contacts first.

- **Prefix match.** Google matches the start of words in names, nicknames, email addresses, phone numbers and, for saved contacts, organizations: `ada` finds "Ada Lovelace", `love` finds her too, `ove` does not.
- **Warm-up.** Google answers a search from a cache that is refreshed after each request, and asks clients to send one search with an empty query first ([Google's guide](https://developers.google.com/people/v1/contacts#search_the_users_contacts)). The worker sends that warm-up once per account and source, the first time it searches them after it starts; two searches starting together share one. It remembers this in memory until it stops, and forgets a warm-up that failed. Accounts are told apart by the name the caller gives, so naming the default account and leaving it out warm up separately, and an account removed and connected again under the same name is not warmed up again until the worker restarts.
- **Stale by one request.** Because the cache is refreshed after a request, not before it, a search can miss anything changed in that account since the worker last searched it, including on the first search after the worker starts. The worker does not wait after the warm-up. When a person expects someone who is not found, search again before saying they are not there.
- **Other contacts are thin.** Google gives only names, email addresses and phone numbers for them: no organizations or photo, and `google-contacts::people::get` cannot read them (their `resource_name` starts with `otherContacts/`).
- **One page.** A search answers at most `limit` people (Google's cap is 30) per source and account; there is no next page.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Contacts is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Google answered with an error, such as 404 for an unknown contact or 403 when the People API is not enabled | Read its `reason` |
| `UnexpectedAnswer` | Google answered with something this worker cannot read; for a change, it may have been written | Read the contact before trying again |
| `Changed` | The contact or group changed since its `etag` was read; nothing was written | Read it again and pass the new `etag` |

A search across accounts lists an account that failed, or that waits for a person to sign in again, in `missed` (with its `sign_in_url` when it has one) and still answers from the others. Only when every account fails does the failure reach the caller.

## Permissions

The reads show other people's names, email addresses, phone numbers, postal addresses, birthdays and notes, and an organization's directory, so none is open to agents without approval until a rule decides what an agent may read unattended. Every write changes a person's address book and always needs approval. `google-contacts::on-config-change` is denied to agents.

## Logs

Each call's wide event carries counts and ids: how many people a search found, how many came from other contacts, how many warm-ups it sent, which accounts answered; the resource names a read or a change touched and which fields a change replaced; how many people or groups a page listed. Never the query, names, group names, email addresses, phone numbers, postal addresses or photo bytes.

## Not here

- **Sync tokens** for incremental listing of contacts, other contacts, groups and the directory: a page token reads everything again.
- **Fields beyond the common ones**: nicknames, relations, events, URLs, custom fields and the rest of Google's Person are neither read nor written.
- **Directory merge sources** (`mergeSources`): directory people come without data merged from the person's own contacts.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Contacts in the Google suite: its address and scopes |
| `src/contracts.ts`, `src/contracts/` | The functions' contracts by resource, and the shape of a person and a group |
| `src/people.ts` | Search, get, get-many, list |
| `src/changes.ts` | Create, update, delete, photos |
| `src/groups.ts` | Contact groups and members |
| `src/others.ts` | Other contacts and the directory |
| `src/person.ts` | Google's Person as the People API answers it, how it becomes this worker's person, and the body a change sends |
| `src/warm-up.ts` | The memory of which account and source had their warm-up |
| `src/served.ts` | Every function the worker serves |
| `tests/` | The handlers against a stand-in for connect |
| `live/` | A fake People API for the local proof (`packages/google-suite`'s README) |
