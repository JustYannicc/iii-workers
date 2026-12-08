# google-contacts

The people a person keeps in Google Contacts as functions on the engine: find someone by name, email address or phone number across every connected Google account, read one contact, and list them, for any Google account connected through [`signalbox-connect`](../connect). It reads through Google's People API and changes nothing.

iii ships no people layer: no stock worker reads an address book. [docs/upstream.md](../../docs/upstream.md#layers-a-service-plugs-into) proposes one, a stock `contacts` worker with `contacts-<provider>` backends offering the same search, get and list. Until it exists, this worker answers under its own name, `google-contacts::`, so it never takes the ids a stock `contacts` worker would use.

Contacts is a service of the Google suite. One Google sign-in serves it, [Gmail](../gmail), [Google Drive](../google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token and has no settings.

## Connect an account

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once (connect's README, "An OAuth app for a suite") and enables the **People API** in its Google Cloud project. After that, a person opens `<public_url>/connect`, ticks Google Contacts under **Google**, presses **Connect Google** and agrees at Google. An account that already has Gmail or Drive shows **Turn on Google Contacts** instead.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-contacts","account":"work"}'   # the link to open
```

It asks Google for two scopes, both read-only:

| Scope | For |
| --- | --- |
| `https://www.googleapis.com/auth/contacts.readonly` | Saved contacts: search, read, list |
| `https://www.googleapis.com/auth/contacts.other.readonly` | Other contacts: people the person exchanged mail with but never saved |

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it; `google-contacts::people::search` asks every connected account with Contacts turned on unless one is named.

| Function | Does |
| --- | --- |
| `google-contacts::people::search` | People whose name, email address, phone number or (saved contacts only) organization starts with the query, in saved contacts and other contacts, per account |
| `google-contacts::people::get` | One saved contact: names, email addresses, phone numbers, organizations, photo, postal addresses, birthdays, notes (plain text or HTML, as `content_type` says) |
| `google-contacts::people::list` | Saved contacts, a page at a time, in an order of choice |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter google-contacts dev
pnpm call google-contacts::people::search '{"query":"ada"}'
pnpm call google-contacts::people::get '{"resource_name":"<people/c… from the search>"}'
pnpm call google-contacts::people::list '{"sort":"last_name","limit":50}'
```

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
| `UnexpectedAnswer` | Google answered with something this worker cannot read | Report it |

A search across accounts lists an account that failed, or that waits for a person to sign in again, in `missed` (with its `sign_in_url` when it has one) and still answers from the others. Only when every account fails does the failure reach the caller.

## Permissions

Nothing here changes Google Contacts, but every function reads other people's names, email addresses, phone numbers and, for `google-contacts::people::get`, postal addresses and birthdays, so none is open to agents without approval until a rule decides what an agent may read unattended.

## Logs

Each call's wide event carries counts and ids: how many people a search found, how many came from other contacts, how many warm-ups it sent, which accounts answered; the resource name a read asked for; how many contacts a page listed. Never the query, names, email addresses, phone numbers or postal addresses.

## Not here

- **Creating, changing and deleting contacts, contact groups, photos, batch reads, copying an other contact to saved contacts, listing other contacts.** Not carried over: no generated-tool importer is planned, so each is added by hand when someone wants it. Writing needs the `https://www.googleapis.com/auth/contacts` scope, and adding it makes every account sign in again.
- **The organization directory** (`people:searchDirectoryPeople`, `people:listDirectoryPeople`). It needs the `directory.readonly` scope and a Workspace account.
- **Sync tokens** for incremental listing.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Contacts in the Google suite: its address and scopes |
| `src/contracts.ts` | The functions' contracts and the shape of a person |
| `src/people.ts` | The handlers |
| `src/person.ts` | Google's Person as the People API answers it, and how it becomes this worker's person |
| `src/warm-up.ts` | The memory of which account and source had their warm-up |
| `tests/` | The handlers against a stand-in for connect |
| `live/fake.ts` | A fake People API for the local proof (`packages/google-suite`'s README) |
