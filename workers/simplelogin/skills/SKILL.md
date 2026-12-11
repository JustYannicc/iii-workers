---
name: simplelogin
description: >-
  Email aliases in a person's SimpleLogin account: get the alias for a website in one call when signing them up somewhere, list, search, make, change, turn off or delete aliases, write to someone from an alias through its reverse alias, and manage mailboxes, domains and settings. Use it whenever an address is needed that should not be the person's real one, or they ask about their aliases.
---

# simplelogin

This worker turns SimpleLogin into functions. SimpleLogin gives a person aliases: addresses that forward to their real mailboxes and that they can turn off or delete when one gets spam. Each function acts as one SimpleLogin account that a person connected through `connect` by naming where its API key is kept; the worker holds no key. Every function takes the account's name as `account`, and uses the default account without it.

It holds no mail. Mail sent to an alias arrives in the person's mailbox, where `email` or `gmail` reads it. It needs `connect` running on the same engine and a connected SimpleLogin account.

## When to Use

- Signing the person up on a website: `simplelogin::aliases::for-site` with the site's address. It returns the alias already used there, or makes one and remembers it for that site (`created` says which). Fill the sign-up form with `alias.email`. If `alias.enabled` is false the person turned it off: ask before turning it on with `simplelogin::aliases::set-enabled`.
- A specific address is wanted (`shop@their-domain`): `simplelogin::aliases::options` lists the suffixes, then `simplelogin::aliases::create-custom` with `prefix` and one `suffix`.
- A person gets spam on an alias: `simplelogin::aliases::set-enabled` with `enabled: false` stops it and keeps the address; `simplelogin::contacts::set-blocked` stops one sender only.
- Finding an alias by site, note or address: `simplelogin::aliases::list` with `query`.
- Writing to someone from an alias: `simplelogin::contacts::create` with the alias and their address, then send from one of the alias's mailboxes (`alias.mailboxes`) to the returned `reverse_alias_address` with `email::send` or `gmail`. The recipient sees the alias.
- Checking what reached an alias: `simplelogin::aliases::activity`.
- Before making many aliases on a free plan: `simplelogin::account::get` says `can_create_alias` and the limit.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can link a key.

## Boundaries

- It cannot connect an account; a person links a key on connect's page. Never ask anyone to paste a key into a chat.
- `simplelogin::aliases::delete` is for good: SimpleLogin never gives the address out again. To stop mail but keep the address, turn the alias off.
- `for-site` keys a site by its exact host name: `www.shop.example` and `shop.example` are two sites. Pass the address the sign-up page is on.
- Every function that changes something needs the person's approval; the reads do not.
- Lists come 20 at a time: pass `next_page` back as `page` until it is null.
- There are no events yet: to learn what reached an alias, read `simplelogin::aliases::activity`.
- Adding a custom domain, directories, a mailbox's PGP key and importing aliases fail with `NotOffered` (SimpleLogin's API cannot; the route is named). Password, two-factor, API keys, deleting the account and paying fail with `NotPossible`: tell the person to do it in SimpleLogin.

## Functions

- `simplelogin::aliases::for-site` — the alias for a website: the existing one, or a new one remembered for it.
- `simplelogin::aliases::list` — aliases 20 at a time, searched with `query` or only pinned, enabled or disabled ones.
- `simplelogin::aliases::get` — one alias by id.
- `simplelogin::aliases::options` — whether an alias can be made, the suffixes a custom alias can end with, and the alias already used on a site.
- `simplelogin::aliases::activity` — what an alias forwarded, replied to, blocked or bounced.
- `simplelogin::aliases::create-random` — a new random alias, remembered for `site` when given.
- `simplelogin::aliases::create-custom` — a new alias with a chosen prefix and suffix.
- `simplelogin::aliases::update` — an alias's note, display name, pin, PGP or mailboxes.
- `simplelogin::aliases::set-enabled` — turn an alias on or off.
- `simplelogin::aliases::delete` — delete an alias for good.
- `simplelogin::aliases::import` — import aliases from CSV; refuses with `NotOffered`.
- `simplelogin::contacts::list` — who an alias has exchanged mail with, and their reverse aliases.
- `simplelogin::contacts::create` — add a contact to write to from an alias; returns its reverse alias.
- `simplelogin::contacts::set-blocked` — block or unblock one contact.
- `simplelogin::contacts::delete` — remove a contact.
- `simplelogin::mailboxes::list` — the real addresses aliases forward to, and the default.
- `simplelogin::mailboxes::create` — add a mailbox; SimpleLogin mails it a link to verify.
- `simplelogin::mailboxes::update` — make a mailbox the default, or change its address.
- `simplelogin::mailboxes::delete` — remove a mailbox, moving its aliases to another or deleting them.
- `simplelogin::mailboxes::set-pgp` — a mailbox's PGP key; refuses with `NotOffered`.
- `simplelogin::domains::list` — the person's own domains.
- `simplelogin::domains::update` — a domain's catch-all, random prefixes, display name or mailboxes.
- `simplelogin::domains::trash` — aliases deleted from a domain.
- `simplelogin::domains::create` — add a domain; refuses with `NotOffered`.
- `simplelogin::directories::create` — make a directory; refuses with `NotOffered`.
- `simplelogin::settings::get` — how random aliases are made, sender format, and the domains random aliases can use.
- `simplelogin::settings::update` — change those settings.
- `simplelogin::notifications::list` — SimpleLogin's notifications.
- `simplelogin::notifications::read` — mark one read.
- `simplelogin::events::watch` — hear about alias activity, alias changes, new contacts and notifications as events; refuses with `NotOffered` until polling is built.
- `simplelogin::account::get` — who the account is, its plan, limits and totals.
- `simplelogin::account::password`, `simplelogin::account::two-factor`, `simplelogin::account::api-key`, `simplelogin::account::delete`, `simplelogin::account::upgrade` — only the person does these; they refuse with `NotPossible`.
