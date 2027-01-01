---
name: google-contacts
description: >-
  Works with a person's Google Contacts: finds out who someone is by name, email address or phone number across every connected Google account, reads and changes saved contacts, their photos and contact groups, merges duplicates, exports and imports vCard or CSV files, saves people Google only collected from mail, and searches a Workspace organization's directory. Use it when someone asks who wrote, how to reach a person, wants a contact added or corrected, or an automation needs to put a name to an email address.
---

# google-contacts

This worker reads and changes Google Contacts. Each function acts in a Google account that a person connected by signing in through `connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`; a search without one looks in every connected account, every other function uses the default account.

Google keeps three kinds of people. Saved contacts are the ones the person added, and they can be changed and grouped under labels (contact groups). Other contacts are people Google collected from mail who were never saved; they can be listed and saved. A Workspace account also has its organization's directory, which can be searched and listed but not changed. It needs `connect` running on the same engine and a Google account with Google Contacts turned on.

## When to Use

- An email address or phone number needs a name: `google-contacts::people::search` with the address or number, then `google-contacts::people::get` on a saved contact for more.
- A person asks how to reach someone, or for a birthday, a postal address or their notes about someone: search, then get the `resource_name` the search gave.
- A person asks to add someone: `google-contacts::people::create`; for someone they only wrote to, `google-contacts::other-contacts::copy` on the search result.
- A person asks to correct a contact: get it, then `google-contacts::people::update` with the fields to replace and the `etag` from the get.
- A person sorts contacts under labels: `google-contacts::groups::list`, then `google-contacts::group-members::modify`.
- A person asks to clean up duplicates: `google-contacts::people::duplicates`, show each group's matches, then `google-contacts::people::merge` only the contacts the person agrees are one person.
- A person wants their contacts as a file, or to load one: `google-contacts::people::export` or `google-contacts::people::import`. An export comes in parts of 1000 contacts; while `complete` is false, pass `next_page_token` back as `page_token` for the next part.
- A colleague at a Workspace organization is not in the person's contacts: `google-contacts::directory::search`.
- A function fails with `AccountNotFound` or `SignInRequired`, or a search lists an account under `missed`: give the person the `sign_in_url` it carries. `Changed`: read the contact again and retry with its new `etag`.

## Boundaries

- `AsksFirst` means nothing was changed: call the function in `function_id`, which fails with `NeedsPersonApproval` until the person approves exactly that call. `FieldNotTaken` names a field the function does not take. `NotWhatWasApproved`: a contact or group is called otherwise by now; read it again and ask with what it says. To delete several contacts give `google-contacts::people::delete-many` up to 500 `contacts`, each with its `name` and as `known_by` an email address or phone number of it, or a company where it has neither; it runs only where the person is shown the whole call (`not_shown_in_full` otherwise), which `google-contacts::people::delete` does not need for one. `NotWhatWasApproved` then lists the contacts that are otherwise in `resource_names`, and none was deleted. After `ServiceUnavailable`, `UnexpectedAnswer` or a `ServiceRefused` with a 5xx `status` some or all of them may be gone: read them again before another call, which asks the person anew. Merge two at a time, more one after another into the same first contact. Elsewhere a contact without a name is given as `{ "known_by": … }`. A label goes with its contacts only when `members` names them all; one of Google's own never (`NotTheirLabel`). `MergedNotDeleted`: the first contact is changed already, the others may still be there; merge those again.
- An update's answer hands back what it replaced as `before`, in the fields it takes: give that again to undo it. `PartNotKept` means nothing was changed, since a field to be replaced holds something that could not be put back: leave that field out. `update-many` names under `refused` and `unknown` the contacts that were not, or may not have been, changed; with `batch_failure` any of `unknown` may have been.
- `NoWayBack`: the contact would leave an old group of Google's own, such as `contactGroups/friends`, which Google lets nobody back into. Nothing was changed; keep that group in `labels`.
- A list given to a change is all of that field: read the contact first and send every entry that should stay. An entry keeps the parts you do not name, known by its company (a job), its street (an address) or its value; null takes a part away. A new or corrected entry in the place of an old one has to give every part the old one has, such as a number's label, and an address with another city every part too. `PartsNotNamed` means nothing was changed: give each part it names, as it is, changed or null, but `main` as true or false, and a whole text such as `formatted` never as it was. Entries with `from_profile` are no part of a change.
- Changes for one account go one at a time: Google asks for that, and parallel changes can fail.
- A search matches the start of words in names, email addresses, phone numbers and, for saved contacts, organizations, so `ada` finds Ada but `da` does not. If `possibly_more` lists an account and source, the search reached its limit there. More people may match. Try a longer name or query in that account. Google offers no next page.
- A search can miss anything changed in an account since the worker last searched it, the first search after the worker starts included: Google's search cache is refreshed after each request. Search again before telling a person someone is not there.
- Other contacts carry only names, email addresses, phone numbers and a photo, and cannot be changed; save one with `google-contacts::other-contacts::copy` first.
- The directory exists only for Workspace accounts, and is turned on separately (Google Contacts directory). Without it the directory functions, and `google-contacts::people::get` of a directory person, fail with `SignInRequired` and a `sign_in_url`; offer that link only for a work or school account. Left without an account, they use one that has the directory on.
- The Trash, Undo changes, a contact's History, Frequently contacted, deleting other contacts, Contacts settings, File as and delegation are not in Google's API for a person yet (an administrator can delegate through the Admin SDK): their functions fail with `NotOffered` naming the planned route. Tell the person to do it in Google Contacts.
- A merge keeps the first contact's name, birthday and gender where it has them, and does not carry over photos or "File as".
- An import that stops part way says where in `stopped`; call it again with `start_at` to go on.

## Functions

- `google-contacts::people::search` — who matches a name, email address or phone number, in saved and other contacts, in every account or one.
- `google-contacts::people::get`, `google-contacts::people::get-many` — one or many saved contacts or directory people, with addresses, birthdays, notes and the etag a change needs.
- `google-contacts::people::list` — every saved contact of one account, a page at a time; pass `next_page_token` back as `page_token` with the same `sort` and `limit`.
- `google-contacts::people::create`, `google-contacts::people::create-many` — save new contacts.
- `google-contacts::people::update`, `google-contacts::people::update-many` — change saved contacts, guarded by their etag.
- `google-contacts::people::delete`, `google-contacts::people::delete-many` — delete one saved contact given its name, or up to 500, each with its name and `known_by` (ask).
- `google-contacts::photos::update`, `google-contacts::photos::replace`, `google-contacts::photos::delete` — set a photo from base64 image bytes where there is none; replace or remove one, given the contact's `name` (both ask).
- `google-contacts::groups::list`, `google-contacts::groups::get`, `google-contacts::groups::get-many` — contact groups (labels) and their members.
- `google-contacts::groups::create`, `google-contacts::groups::update`, `google-contacts::groups::delete` — make and rename the person's own groups; delete one, given its `name` and `member_count` (asks).
- `google-contacts::group-members::modify` — put contacts into a group or take them out.
- `google-contacts::other-contacts::list`, `google-contacts::other-contacts::copy` — people collected from mail, and saving one as a contact.
- `google-contacts::directory::search`, `google-contacts::directory::list` — the Workspace organization's people and shared contacts.
- `google-contacts::people::duplicates`, `google-contacts::people::merge` — find contacts that look like one person; merge them, given `names` and `resource_names` as found (asks).
- `google-contacts::people::export`, `google-contacts::people::import` — contacts as a vCard or CSV file's text, and back.
- `google-contacts::trash::list`, `google-contacts::trash::restore`, `google-contacts::trash::empty`, `google-contacts::changes::undo`, `google-contacts::people::history`, `google-contacts::people::frequent`, `google-contacts::other-contacts::delete`, `google-contacts::settings::get`, `google-contacts::settings::update`, `google-contacts::delegates::list`, `google-contacts::delegates::add`, `google-contacts::delegates::remove`, `google-contacts::file-as::get`, `google-contacts::file-as::update` — not offered by Google's API yet; each fails with `NotOffered` and the planned route.
