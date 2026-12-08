---
name: google-contacts
description: >-
  Finds out who a person is from Google Contacts: searches saved contacts and other contacts by name, email address or phone number across every connected Google account, and reads one contact's details. Use it when someone asks who wrote, how to reach a person, or an automation needs to put a name to an email address.
---

# google-contacts

This worker reads Google Contacts. Each function acts in a Google account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and a search without one looks in every connected account.

Google keeps two kinds of people: saved contacts, which the person added, and other contacts, which Google collects from people they exchanged mail with. A search looks in both and says which one each person came from. It needs `signalbox-connect` running on the same engine and a Google account with Google Contacts turned on.

## When to Use

- An email address or phone number needs a name: `google-contacts::people::search` with the address or number, then `google-contacts::people::get` on a saved contact for more.
- A person asks how to reach someone: search by name, read the email addresses and phone numbers in the answer.
- A person asks for a birthday, a postal address or their notes about someone: `google-contacts::people::get` with the `resource_name` from a search.
- A function fails with `AccountNotFound` or `SignInRequired`, or a search lists an account under `missed`: give the person the `sign_in_url` it carries.

## Boundaries

- It only reads. It cannot add, change or delete contacts or contact groups.
- A search matches the start of words in names, email addresses, phone numbers and, for saved contacts, organizations, so `ada` finds Ada but `da` does not. It answers at most 30 people per source and account, with no further pages.
- A search can miss anything changed in an account since the worker last searched it, the first search after the worker starts included: Google's search cache is refreshed after each request. Search again before telling a person someone is not there.
- Other contacts carry only names, email addresses and phone numbers, and `google-contacts::people::get` reads only saved contacts (`people/c…`), not other contacts (`otherContacts/c…`).
- It does not search a company directory.

## Functions

- `google-contacts::people::search` — who matches a name, email address or phone number, in saved and other contacts, in every account or one.
- `google-contacts::people::get` — one saved contact with addresses, birthdays and notes.
- `google-contacts::people::list` — every saved contact of one account, a page at a time; pass `next_page_token` back as `page_token` with the same `sort` and `limit`.
