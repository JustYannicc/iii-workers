# google-contacts

The people a person keeps in Google Contacts as functions on the engine, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): find someone by name, email address or phone number across every connected Google account; read, list, create, change and delete saved contacts and their photos; manage contact groups (labels) and who is in them; list other contacts and save one; and search the Workspace directory of a person's organization. It works through Google's People API.

iii ships no people layer: no stock worker reads an address book. [docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#layers-for-a-persons-own-data) proposes one, a stock `contacts` worker that forwards to a provider's worker (this one for Google), offering the same search, get, list and changes. Until it exists, this worker answers under its own name, `google-contacts::`, so it never takes the ids a stock `contacts` worker would use.

Contacts is a service of the Google suite. One Google sign-in serves it, [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail), [Google Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token and has no settings.

## Install

```sh
iii call compose::add worker=google-contacts worker=connect
```

## Quickstart

With a Google account connected and Google Contacts turned on for it (see Configuration):

```sh
iii call google-contacts::people::search query=ada
# { "people": [ { "account": "work", "source": "contacts", "resource_name": "people/c…", "name": "Ada Lovelace",
#   "emails": [ { "type": "work", "value": "ada@example.com" } ], "phones": [ … ], "organizations": [ … ],
#   "photo_url": null } ], "missed": [] }

iii call google-contacts::people::get account=work resource_name=people/c<id>
# { "resource_name": "people/c…", "name": "Ada Lovelace", "etag": "…", "emails": [ … ], "phones": [ … ], "addresses": [ … ],
#   "birthdays": [ { "date": "1815-12-10", "text": null } ], "labels": ["contactGroups/myContacts"], "biographies": [ … ], … }
```

## Configuration

No settings.

### Connect an account

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) and enables the **People API** in its Google Cloud project. Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has the services to ask for ticked. If Google Contacts is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-contacts","account":"work"}'   # the link to open
```

The worker registers two services of the Google suite, each with its own scopes, checked on its method's page in the [People API reference](https://developers.google.com/people/api/rest):

| Service | Scope | For |
| --- | --- | --- |
| `google-contacts` (Google Contacts) | `https://www.googleapis.com/auth/contacts` | Saved contacts and contact groups: read and change (it includes `contacts.readonly`) |
|  | `https://www.googleapis.com/auth/contacts.other.readonly` | Other contacts, people the person exchanged mail with but never saved: search, list, copy into saved contacts. `contacts` does not cover them |
| `google-contacts-directory` (Google Contacts directory) | `https://www.googleapis.com/auth/directory.readonly` | The Workspace directory of the person's organization: `google-contacts::directory::search`, `::directory::list`, and `google-contacts::people::get` / `::get-many` of a directory person (`people/` and digits) |

A personal Google account has no Workspace directory. A private Gmail account leaves it off by itself. For a work or school account, leave **Google Contacts directory** ticked when connecting, or tick it later under **Choose services** in the account's menu in **Connections**. You can also request a sign-in link with this command.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-contacts-directory","account":"work"}'
```

Without it, the directory functions fail with `SignInRequired` (or `AccountNotFound`) and its `sign_in_url`; every other function works.

An account connected before this worker asked for `contacts` signs in again once to turn it on. A Workspace account that had the directory under Google Contacts before it became a service of its own turns **Google Contacts directory** on once; until then its directory calls fail with `SignInRequired`.

A directory call that names no account goes to a connected account with the directory on (the default one among them first), not to the suite's default account, which may be a personal one without a directory.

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
| `google-contacts::people::update` | Changes a saved contact; a list given is all of that field, and an entry keeps the parts it does not name |
| `google-contacts::people::update-many` | Changes up to 200 saved contacts in one request |
| `google-contacts::people::delete` | Deletes a saved contact, given its `name` (**asks**) |
| `google-contacts::people::delete-many` | Deletes up to 500 saved contacts in one request, each given with its name and an email address or phone number, or a company, once the person was shown them all (**asks**) |
| `google-contacts::photos::update` | Sets the photo of a saved contact that has none, from base64 image bytes |
| `google-contacts::photos::replace` | Sets it where there is one already, which this worker cannot bring back (**asks**) |
| `google-contacts::photos::delete` | Removes a saved contact's photo, given its `name` (**asks**) |
| `google-contacts::groups::list` | Contact groups (labels), the person's own and Google's system groups, with member counts |
| `google-contacts::groups::get` | One group and its members' resource names |
| `google-contacts::groups::get-many` | Up to 200 groups at once |
| `google-contacts::groups::create` | Creates a group |
| `google-contacts::groups::update` | Renames a group the person made |
| `google-contacts::groups::delete` | Deletes a group, given its `name` and `member_count`, and its contacts with it only when told to and given all its `members` (**asks**) |
| `google-contacts::group-members::modify` | Adds contacts to a group and removes others |
| `google-contacts::other-contacts::list` | Other contacts, a page at a time |
| `google-contacts::other-contacts::copy` | Saves an other contact as a contact |
| `google-contacts::directory::search` | People of the Workspace directory by the start of a name, email address or phone number |
| `google-contacts::directory::list` | The Workspace directory, a page at a time |
| `google-contacts::people::duplicates` | Contacts that look like one person (same email, phone number or name), as Merge & fix suggests |
| `google-contacts::people::merge` | Merges two contacts, or three with short names, given their `names`, into the first one and deletes the rest (**asks**) |
| `google-contacts::people::export` | All, some or one label's contacts as a vCard, Google CSV or Outlook CSV file's text, in parts of 1000 contacts unless asked: `next_page_token` gives the next part |
| `google-contacts::people::import` | Contacts from a vCard or CSV file's text, under a new label |

Google's People API does not offer everything Google Contacts does. These functions exist with the input and output they will have, and fail with `NotOffered`, naming the capability and the planned route, so the gap is visible instead of missing:

| Function | In Google Contacts | Planned route |
| --- | --- | --- |
| `google-contacts::trash::list`, `::trash::restore`, `::trash::empty` | Trash: deleted contacts for 30 days, restore, delete forever | Browser, contacts.google.com/trash |
| `google-contacts::changes::undo` | Fix & manage, Undo changes | Browser |
| `google-contacts::people::history` | A contact's History | Browser |
| `google-contacts::people::frequent` | Frequently contacted | Browser |
| `google-contacts::other-contacts::delete` | Deleting other contacts | Browser |
| `google-contacts::settings::get`, `::settings::update` | Name format, sort order, saving people one interacts with | Browser |
| `google-contacts::delegates::list`, `::delegates::add`, `::delegates::remove` | Delegate access to one's contacts (Workspace) | Browser; an administrator has the Admin SDK's Contact Delegation API |
| `google-contacts::file-as::get`, `::file-as::update` | File as, how a contact is filed and sorted | Browser, the contact's edit page: Google's API neither reads nor writes it |

The planned browser route is iii's stock `browser` worker driving Google Contacts' own page behind the same function, so once it is built a caller will see no difference. It will need the Google account signed in once in the browser worker's shared, persistent profile, by a person (`browser::handoff` for the password and second factor); this worker never signs in.

```sh
pnpm --filter connect dev
pnpm --filter google-contacts dev
pnpm call google-contacts::people::search '{"query":"ada"}'
pnpm call google-contacts::people::get '{"resource_name":"<people/c… from the search>"}'
pnpm call google-contacts::people::list '{"sort":"last_name","limit":50}'
pnpm call google-contacts::people::create '{"name":{"given":"Ada","family":"Lovelace"},"emails":[{"value":"ada@example.com"}]}'
pnpm call google-contacts::people::update '{"resource_name":"people/c…","etag":"<etag from get>","phones":[{"value":"+1 555 0100","type":"mobile"}]}'
```

### What asks the person first

What this worker cannot give back runs only after the person approves exactly that call in approval-gate ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), and otherwise fails with `NeedsPersonApproval` and changes nothing (`onBehalf: "deletes_for_good"`). Put these functions in approval-gate's `always_ask`:

| Asks | What goes |
| --- | --- |
| `google-contacts::people::delete`, `::delete-many` | The contacts. Google Contacts keeps what a person deletes there [in its bin for 30 days](https://support.google.com/contacts/answer/7280886); Google does not say whether a deletion through its API goes there too, so the line says "may" |
| `google-contacts::people::merge` | The contacts merged into the first, the same way. Lost are their photos, their "File as", and their name, birthday and gender where the first has one; all else is carried over (Merge, below) |
| `google-contacts::groups::delete` | The label, and who was in it; with `delete_contacts` its contacts too |
| `google-contacts::photos::delete`, `::replace` | The old photo, which nothing here brings back |

The person reads one line that names what goes, so the call carries it: the `name` (for a merge `names`, in the order of `resource_names`), and for a group its `member_count` too, as the reads give them. The worker compares them with Google after the approval and before the change, and fails with `NotWhatWasApproved` when something is otherwise, or when Google answers with another resource name than asked for. Characters nobody sees stand in the line by their number (`\u200d`).

- **A contact without a name** is called by what else tells who it is: `{ "known_by": "ada@example.com" }` with an email address or a phone number of it, or a company where it has neither. The worker holds the call to that as to a name, and takes null only for a contact that has none of these.
- **A label with its contacts** needs all its `members`, as `google-contacts::groups::get` gives them with `members_limit` 1000. Nothing is deleted when Google gives others, or does not say how many there are. A contact put into the label in the moment between that look and the deletion goes with it, since Google takes no condition with it. For a label with more than 1000 contacts, take contacts out of it first in several calls, or delete it in Google Contacts.
- **A group of Google's own**, such as `contactGroups/myContacts`, is never deleted (`NotTheirLabel`).
- **What does not fit in the line of a merge is refused.** With ids as long as Google's usually are, and the default account, each name may have about 31 letters for two contacts and 9 for three, when all are equally long. More than three are always refused: merge them one after another into the same first contact.
- **Many contacts at once** go by [a line that counts them](#deleting-many-contacts).

An image is longer than the 256 characters approval-gate's card shows, so replacing a photo needs an allow from where the whole call is shown (person-approval's README, "What the person sees"). `google-contacts::photos::update` looks first and fails with `AsksFirst` when there is a photo, or when Google does not say. In Google Contacts a person can [undo all changes](https://support.google.com/contacts/answer/7280886) to their contacts of up to 30 days, all at once; Google does not say whether that brings a photo back. Google takes no etag with a photo, so one that somebody sets between that look and the change, a moment later, is replaced all the same. A photo set after the person said yes is replaced or deleted too: the call says whose photo goes, not which.

`google-contacts::delegates::add` and `::remove` are sends (`onBehalf: "sends"`), and `google-contacts::trash::empty`, `google-contacts::changes::undo` and `google-contacts::other-contacts::delete` deletions for good: they have the lines they will keep and refuse every call, as do `google-contacts::trash::restore`, `google-contacts::file-as::update` and `google-contacts::settings::update`, which are the person's own, since Google's API does not offer them. Every other write runs.

### Deleting many contacts

`google-contacts::people::delete-many` takes up to 500 `contacts`. A few stand whole in the line; of more the person reads how many there are and that there is more to read:

> 40 contacts. Delete them from your contacts. Google Contacts may keep them in its bin for 30 days, or they are gone FOR GOOD. More: open the whole call. Some of it: contacts "Ada Lovelace", "Alan Turing", "Barbara Liskov". As account "work"

```json
{
  "contacts": [
    {
      "name": "Ada Lovelace",
      "known_by": "ada@example.com",
      "resource_name": "people/c1"
    },
    {
      "name": null,
      "known_by": "+44 7700 900123",
      "resource_name": "people/c2"
    }
  ]
}
```

- **Every call runs only when the person was shown the whole call,** one for a single contact too. That takes an approval-gate that signs its answers and says so, a place that shows calls whole, such as Inbox's [decision page](https://github.com/JustYannicc/iii-workers/tree/main/workers/inbox#deciding-a-held-call), and the gate's [receipt key](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#signed-receipts) in this worker. Otherwise it is refused with `not_shown_in_full`, `no_gate`, `gate_without_receipts` or `receipt_unsigned`. `google-contacts::people::delete` deletes one contact without that.
- **Each entry says by itself who goes.** `known_by` tells two contacts of one name apart: an email address or a phone number of the contact, as `google-contacts::people::get` gives it. A company counts only for a contact that has neither, since two people of one name can work at the same one. It is null only for a contact that has none of these. Two contacts alike in both are told apart by their `resource_name` alone.
- **All are compared before any is deleted.** The worker reads every contact after the approval, 200 in a request, as many as Google takes. When one has another name, no longer has what `known_by` says, is not given by Google, or is answered twice or under another resource name than asked for, nothing is deleted, and `NotWhatWasApproved` lists each such contact in `resource_names`. A contact that changes in the moment between that read and the deletion goes all the same, since Google takes no condition with it.
- **All go in one request.** Google says nothing of one that deletes only some of them. When its answer is lost or an error of its own (`ServiceUnavailable`, `UnexpectedAnswer`, `ServiceRefused` with a 5xx status), some or all may be gone: read them again before another call, which asks the person anew.
- **What Inbox's page cannot allow:** a call of more than 100,000 characters, and one with a value that looks like a credential, such as a contact named "Token: 12345678". The person can only deny it there. 500 contacts with names of ordinary length are about half of that. Delete fewer at once, and leave such a contact to `google-contacts::people::delete`.
- More than 500 contacts, none, or one named twice is refused.

### How a change works

- **A list given is all of that field.** `emails` with one address removes the others, and a field left out is not touched. `birthday: null`, `name: null` and `notes: null` remove them.
- **An entry given keeps the parts it does not name** (`src/keeps.ts`). It is laid over the one it stands for, and null takes a part away. A job is known by its company, an address by its street, any other entry by its value, username, person or date, whatever its capitals. Of two at one company the title decides, of two in one street the city; where that does not tell them apart, neither is taken for the other. The only job or address of a contact, given alone without its company or street, is laid over the one there: `[{ title: "Director" }]` changes the title and nothing else.
- **What a call leaves open is refused.** Where an entry goes and another comes, each one that comes has to speak of every part the old one has, so a corrected phone number also gives its label. Some parts say the same thing or lie in each other, and one that changes has to be given with the others the contact has: a country with its code and the other way round, every part of a birthday, and a whole text (`formatted`, `unstructured`, `phonetic_full`, a birthday's `text`) with the parts it says. An address given with another city is another address, and every part of the old one has to be spoken of. `phonetic_given` and the like stay when only the name itself changes, so give them too. The call then fails with `PartsNotNamed`, which says which entry it means, by its place in `google-contacts::people::get` (the contact's own entries come first there; those of a linked Google profile say `from_profile` and are in no change), and which parts, and nothing is written. It never says what they hold, since a failure can end up in traces.
- **A whole text is old once a part it says changes,** also where the call gives it back as it was read. `formatted` and `unstructured` then go, and Google puts them together anew; one that says more than the parts do is refused like any other part, as are `phonetic_full` and a birthday's `text`: give it changed or as null. One case is left: among several addresses, a new one that names every part there is, `main` too, is taken with the text it gives, since that is how `before` looks.
- **The main entry.** With one entry before and one after, the mark stays by itself. With several, a new entry in the place of the main one has to say `main`, as true or false. `before` says it of every entry.
- **What it replaced comes back.** The answers of `google-contacts::people::update` and `::update-many` hand back what the replaced fields held (`before`), as the function itself takes them: give them again beside the `resource_name` to undo the change; the list `google-contacts::people::update-many` answers can be given again as `contacts`. That restores the contact exactly as long as nobody else changed it; pass the answer's `etag` with it, and a change in between is refused instead of overwritten. Every part Google lets a change write is among them, the dates of a job, HTML notes and which entry of a field is the main one (`main`) included. A field that holds something this worker could not write back fails with `PartNotKept`, which names the part, before anything is written; one Google answers in a way the worker can't read fails with `UnexpectedAnswer`, and nothing is changed either. `google-contacts::groups::update` answers the old name. `google-contacts::group-members::modify` answers who of the contacts named was in the group (`were_in`): when Google does not give every member, the worker asks each contact, up to 100, and for more `were_in` is null. An answer of `google-contacts::people::update` that is lost loses `before` too, so read first when it matters.
- **Several at once.** `google-contacts::people::update-many` reads every contact first: when one is not as its etag says, or can't be changed, nothing is written for any. A contact that changes in the instant after that can be refused alone while the others are written. Google answers for each: one it refused is in `refused` with Google's code and not in `before`; one it does not say of, or had an error of its own with, is in `unknown` and in `before`. When Google refuses the whole request or its answer is lost, `batch_failure` says why, with Google's `code` when it gave one (`FAILED_PRECONDITION`: a contact changed meanwhile), every contact is in `unknown` and in `before`, and some may have been written: read them before trying again.
- **Out of a group for good.** Of Google's own groups only `contactGroups/myContacts` and `contactGroups/starred` take contacts; the others, such as `contactGroups/friends`, only let them go. Taking a contact out of one of those, by `google-contacts::group-members::modify` or by leaving it out of `labels`, fails with `NoWayBack` and changes nothing.
- **A field a write does not take** is refused by its name (`FieldNotTaken`), never ignored, inside lists and objects too.
- **Guarded by the etag.** `google-contacts::people::get` answers the contact's `etag`. Pass it to `update` or `update-many`, and the change is refused with `Changed` when the contact changed since, with nothing written. Without an etag the change is laid over the contact as it is when the worker reads it, just before writing. Groups work the same way with `google-contacts::groups::update`.
- **One read before each update.** Google wants a change to carry the contact's sources and etag, so an update reads the contact first and sends it back with the change, as Google's own samples do. `update-many` reads each contact (eight at a time) and sends one request; a contact that does not change a field another one changes gets it back as read.
- **One at a time.** Google asks that changes for one person be sent one after another, not at once. The worker sends each call's change in one request; callers should not run several changes for the same account in parallel.
- **Reading many.** `google-contacts::people::get-many` and `google-contacts::groups::get-many` read each one on its own, eight at a time.

### Merge & fix, export and import

Google's API has no merge, export or import, so the worker does them with its own reads and writes.

- **Duplicates** reads every saved contact (10000 unless `most_contacts` says otherwise) and pairs those sharing an email address (any case), a phone number (its last nine digits, so +44 7700 … and 07700 … match) or a name. Each group lists its pairs and what each pair shares, since a group can join two people through a third. A key held by more than five contacts (a switchboard, a family landline, a shared mailbox) joins nobody.
- **Merge** reads every field a change can write from each contact, then writes the first one (`src/combine.ts`). All of its own stays: every entry, its name, birthday and gender, and its note as it is. From the others comes every entry that says anything the first does not have, and each paragraph of their notes it does not have; a name, birthday or gender only where the first has none. An entry counts as there when one with the same parts is: capitals make no difference in email addresses alone, and +44 7700 … and 07700 … are one number, as Google counts them, unless something stands beside it, such as an extension. The same number or address under another label stays beside the first. Only then are the others deleted. When that fails, or its answer is lost, the call fails with `MergedNotDeleted`: the first contact is changed already, and merging again repeats nothing. What is lost: the others' photos (copying one needs its bytes, which connect cannot carry yet); their "File as", which Google's API neither gives nor takes; their name, birthday and gender where the first has one; which entry of theirs was their main one; how they wrote a number the first has too; and a change made to one of them between the read and the delete, since Google's delete takes no etag. To merge more than fit in one line, merge one after another into the same first contact.
- **Export** writes the file in the worker and answers its text. **Import** reads the text, puts each contact under a label ("Imported on" and the date, as Google does, or `label_name`; an existing label of that name is used) and creates them 200 at a time, one batch after another. When Google refuses a batch, the answer says what was created and `stopped.at`; calling again with `start_at` goes on without repeats.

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
| `AsksFirst` | The change belongs to a function that asks; nothing was changed | Call the function in `function_id`, which asks the person |
| `NoWayBack` | A contact would leave a group Google puts nobody back into (`group`); nothing was changed | Leave the contact in it |
| `PartsNotNamed` | The call does not say what becomes of parts the contact has (`entries`: the field, which entry, the parts); nothing was changed | Read the contact and give each part: as it is, changed, or null to take it away |
| `PartNotKept` | A field to be replaced holds something this worker could not write back (`parts`); nothing was changed | Leave that field out, or the person changes it in Google Contacts |
| `NeedsPersonApproval` | A function that asks was called without the person's approval of exactly that call; nothing was done | Ask again in a way the person can approve |
| `NotWhatWasApproved` | A contact is called otherwise than the call says, or Google gives another one for its resource name, or a group is called otherwise, or it has another number of contacts; nothing was changed | Read it again and ask with what it says now |
| `FieldNotTaken` | A write was given a field it does not take, by name in `fields`; nothing was changed | Leave it out |
| `NotOffered` | Google's API does not offer this yet; the failure names the planned route | Do it in Google Contacts for now |

A search across accounts lists an account that failed, or that waits for a person to sign in again, in `missed` (with its `sign_in_url` when it has one) and still answers from the others. Only when every account fails does the failure reach the caller.

## Permissions

The reads show other people's names, email addresses, phone numbers, postal addresses, birthdays and notes, and an organization's directory, so none is open to agents without approval until a rule decides what an agent may read unattended. The functions marked **asks** refuse without the person's approval by themselves; the `::describe` functions are the lines the person reads, and change nothing. Whether an agent's call of any other write waits is the deployment's gate to say.

## Logs

Each call's wide event carries counts and ids: how many people a search found, how many came from other contacts, how many warm-ups it sent, which accounts answered; the resource names a read or a change touched and which fields a change replaced; how many people or groups a page listed. Never the query, names, group names, email addresses, phone numbers, postal addresses, photo bytes or file text. The worker turns off iii's copying of function input and output into traces (`III_DISABLE_TRACE_PAYLOADS`), which would otherwise hold people's details and, on export and import, whole address books.

## Not here

- **Sync tokens** for incremental listing of contacts, other contacts, groups and the directory: a page token reads everything again.
- **Gender and the fields Google keeps for apps** (`genders`, `clientData`, `externalIds`): Google Contacts' own form does not show them.
- **Directory merge sources** (`mergeSources`): directory people come without data merged from the person's own contacts.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Contacts and its directory in the Google suite: their address, scopes, and the directory's opt-in |
| `src/contracts.ts`, `src/contracts/` | The functions' contracts by resource, and the shape of a person and a group |
| `src/people.ts` | Search, get, get-many, list |
| `src/changes.ts` | Create, update, delete |
| `src/photos.ts` | Set, replace and remove a photo |
| `src/groups.ts` | Contact groups and members |
| `src/asks.ts`, `src/takes.ts`, `src/lines.ts`, `src/words.ts` | How a write leaves something to one that asks and holds a call to what the person read; fields not taken; the lines the person reads |
| `src/called.ts` | What a call says a contact is called, and whether it still is |
| `src/others.ts` | Other contacts |
| `src/directory.ts`, `src/contracts/directory.ts` | The Workspace directory, through the directory service |
| `src/duplicates.ts`, `src/merge.ts`, `src/combine.ts` | Merge & fix: duplicates, merge, and what a merge writes |
| `src/files.ts`, `src/formats.ts` | Export and import, and the vCard and CSV formats |
| `src/planned.ts` | What Google's API does not offer, failing with the planned route |
| `src/body.ts` | The Person body a change sends |
| `src/keeps.ts` | What a change keeps of an entry it does not name every part of |
| `src/person.ts` | Google's Person as the People API answers it, and how it becomes this worker's person |
| `src/warm-up.ts` | The memory of which account and source had their warm-up |
| `src/served.ts` | Every function the worker serves |
| `tests/` | The handlers against stand-ins for connect and approval-gate |
| `live/` | A fake People API for the local proof (`packages/google-suite`'s README): `fake.ts` for Contacts, `directory-fake.ts` for the directory; pass both to the stand-in |
