---
name: simplelogin
description: >-
  Email aliases in a person's SimpleLogin account: get the alias for a website in one call when signing them up somewhere, list, search, make, change, turn off or delete aliases, write to someone from an alias through its reverse alias, and manage mailboxes, domains and settings; tells automations when mail reaches an alias, an alias is made, someone new writes, or SimpleLogin posts a notification. Use it whenever an address is needed that should not be the person's real one, they ask about their aliases, or an automation should start from one of those.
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
- An automation should start when mail reaches an alias, an alias is made, someone new writes to one, or SimpleLogin posts a notification: observe its event (below), never poll the lists.
- Before making many aliases on a free plan: `simplelogin::account::get` says `can_create_alias` and the limit.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can link a key.

## Boundaries

- It cannot connect an account; a person links a key on connect's page. Never ask anyone to paste a key into a chat.
- `simplelogin::aliases::delete`, `simplelogin::contacts::delete` and `simplelogin::mailboxes::delete` run only once the person approved exactly that call. Each takes the addresses as they are now, which the person reads (`email_now`, `contact_now`, `alias_now`, and `aliases_now`, how many aliases a mailbox has); `NotWhatWasApproved` when one does not hold. To stop mail but keep an address, turn the alias off.
- `for-site` keys a site by its exact host name: `www.shop.example` and `shop.example` are two sites. Pass the address the sign-up page is on.
- Every function that changes something needs the person's approval; the reads do not.
- Lists come 20 at a time: pass `next_page` back as `page` until it is null.
- No event says an alias was turned on or off or deleted: SimpleLogin's API cannot show it cheaply. Read the alias when it matters.
- Adding a custom domain, directories, a mailbox's PGP key and importing aliases fail with `NotOffered` (SimpleLogin's API cannot; the route is named). Password, two-factor, API keys, deleting the account and paying fail with `NotPossible`: tell the person to do it in SimpleLogin.
- A write refuses a call with a field it does not take ("it takes no field …") and does nothing: correct the name and call again.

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
- `simplelogin::aliases::delete` — delete an alias; asks the person.
- `simplelogin::aliases::import` — import aliases from CSV; refuses with `NotOffered`.
- `simplelogin::contacts::list` — who an alias has exchanged mail with, and their reverse aliases.
- `simplelogin::contacts::create` — add a contact to write to from an alias; returns its reverse alias.
- `simplelogin::contacts::set-blocked` — block or unblock one contact.
- `simplelogin::contacts::delete` — remove a contact and its reverse alias for good; asks the person.
- `simplelogin::mailboxes::list` — the real addresses aliases forward to, and the default.
- `simplelogin::mailboxes::create` — add a mailbox; SimpleLogin mails it a link to verify. Runs only on the person's approval of exactly that call (`NeedsPersonApproval` otherwise).
- `simplelogin::mailboxes::update` — make a mailbox the default, or change its address. Takes its address now (`email_now`), which the person reads; `NotWhatWasApproved` when it is another. `email` and `cancel_email_change` go in two calls. Runs only on their approval of exactly that call.
- `simplelogin::mailboxes::delete` — remove a mailbox, moving its aliases to another (`transfer_aliases_to`), or letting those without another mailbox go with it; asks the person.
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
- `simplelogin::account::get` — who the account is, its plan, limits and totals.
- `simplelogin::account::password`, `simplelogin::account::two-factor`, `simplelogin::account::api-key`, `simplelogin::account::delete`, `simplelogin::account::upgrade` — only the person does these; they refuse with `NotPossible`.
- `simplelogin::on-alias-activity` — the mail event: observe it, never call it (only simplelogin does).
- `simplelogin::on-alias-created` — the new-alias event: observe it, never call it.
- `simplelogin::on-contact-created` — someone new wrote to an alias: observe it, never call it.
- `simplelogin::on-notification` — SimpleLogin posted a notification: observe it, never call it.

## Observing events

Each event is called once per change in the account named by the `events_account` setting (the default account unless set), with ids and what happened, never an address or a mail's words. `simplelogin::on-alias-activity` carries `kind` (`forwarded`, `replied`, `blocked`, `bounced`) and `alias_id`; `simplelogin::on-alias-created` an `alias_id`; `simplelogin::on-contact-created` an `alias_id` and `contact_id`; `simplelogin::on-notification` a `notification_id`. Read the rest with `simplelogin::aliases::get`, `simplelogin::aliases::activity`, `simplelogin::contacts::list` or `simplelogin::notifications::list`. Filter on `input.kind` to receive only what you act on.

The worker asks SimpleLogin every `poll_seconds` (60) while something observes, so an event arrives up to a minute late. An event can come twice: act once per `event_id`. A subscriber that was away while others observed misses what they got; read the lists after a long absence.

```ts
worker.registerFunction("inbox::on-alias-blocked", async ({ input }) => {
  await note(input.alias_id);
  return null;
});
worker.observe(
  {
    function_id: "simplelogin::on-alias-activity",
    filters: { "input.kind": { $eq: "blocked" } },
    capture: ["input"],
  },
  "inbox::on-alias-blocked"
);
```
