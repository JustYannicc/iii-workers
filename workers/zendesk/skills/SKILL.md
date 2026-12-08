---
name: zendesk
description: >-
  Works a person's Zendesk Support as they do in the agent workspace: reads tickets, their conversations, views and search, looks people up, and, with approval, opens tickets, replies or adds internal notes, changes fields, applies macros and attaches files; anything else in Zendesk's Support API is reachable too. Use it when someone asks about their support tickets or wants something done on one.
---

# zendesk

This worker turns a Zendesk account into functions. Each one acts as one Zendesk account that a person connected through the `connect` worker by giving its subdomain (the `acme` of `acme.zendesk.com`) and signing in there; the worker itself holds no token. A person can connect several and name each, such as `work`. Every function takes that name as `account`, and uses the default one when it is left out. Zendesk applies the person's own role and plan to every call, so an agent sees and changes exactly what that person could in Zendesk's agent workspace.

Ticket ids, user ids and view ids are Zendesk's numbers. Every ticket comes back with `link`, the address a person opens it at.

It needs `connect` running on the same engine and at least one connected Zendesk account.

## When to Use

- Someone asks what is in their queue: `zendesk::views::list`, then `zendesk::views::tickets`.
- Someone asks about tickets matching something (a customer, a tag, a status, words): `zendesk::search` with Zendesk's search syntax, such as `type:ticket status<solved requester:ada@example.com`.
- Someone names a ticket: `zendesk::tickets::get` for its fields, `zendesk::comments::list` for the conversation, `zendesk::users::get` for who asked.
- Someone wants to answer: `zendesk::comments::create` with `public: true` emails the requester; `public: false` is an internal note. Say which before sending. It can set the status in the same update.
- Someone wants a ticket assigned, re-prioritised, tagged or solved: `zendesk::tickets::update`; pass the `updated_at` you read so a change made meanwhile is not overwritten.
- Someone wants a standard answer: `zendesk::macros::list`, then `zendesk::macros::apply`.
- A custom field's id or allowed values are needed: `zendesk::ticket-fields::list`.
- A customer's screenshot or file matters: `zendesk::attachments::download`. To send one: `zendesk::uploads::create`, then pass its token to `zendesk::comments::create`.
- Anything else Zendesk's Support API offers (organizations, groups, merging tickets, SLA policies, triggers, satisfaction ratings): `zendesk::api::read` or `zendesk::api::write` with the path from Zendesk's API reference.
- Someone asks which API tokens or OAuth apps reach their Zendesk, or wants one removed: `zendesk::api-tokens::list`, `zendesk::oauth-clients::list`, `zendesk::oauth-tokens::list`, and their `delete` or `revoke`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.
- A function fails with `NotOffered`: it is not carried out yet, or cannot be; tell the person its `route`, and do not try `zendesk::api::*` instead.

## Boundaries

- It cannot connect an account. A person signs in on connect's page; never ask for a password or token in a chat.
- Every function that writes acts in the person's name and needs approval; a public reply reaches a customer by email.
- Zendesk's search returns at most 1000 results across pages; narrow the query rather than paging far.
- It carries out what lives under `/api/v2` of the account's subdomain: Support, and through `zendesk::api::read` the Help Center's articles and Talk's call logs. Explore reports, billing, messaging and live chat, who is viewing a ticket and sidebar apps have functions that refuse with `NotOffered` and name their route.
- It never creates or shows a credential: creating an OAuth client, a new client secret and a webhook's signing secret refuse until connect can put them straight into the secret store. Zendesk no longer creates API tokens at all, and turns the rest off on 2027-04-30.
- Removing the OAuth client or sign-in connect itself uses for this Zendesk ends this account's connection until someone signs in again.
- `zendesk::api::*` take paths under `/api/v2` only and return Zendesk's answer untyped, with its credentials blanked; prefer a typed function when one fits. A write that would carry a credential (a password, a token, a webhook's authentication) refuses with `NotOffered`: a credential reaches Zendesk only by `secret://` reference.

## Functions

- `zendesk::me::get` — the connected person's own Zendesk user and role.
- `zendesk::tickets::list` — the tickets the person can see, newest change first, by cursor; archived ones only through search.
- `zendesk::tickets::get` — one ticket with every field a person sees on it.
- `zendesk::tickets::create` — open a ticket, for the person or a requester by user id or email. A write.
- `zendesk::tickets::update` — change status, priority, type, assignee, group, tags, subject, due date or custom fields. A write.
- `zendesk::comments::list` — a ticket's conversation, replies and internal notes, with their files.
- `zendesk::comments::create` — reply to the requester or add an internal note, optionally with a status and files. A write.
- `zendesk::attachments::download` — one file from a comment, as base64.
- `zendesk::uploads::create` — upload a file to attach to the next comment. A write.
- `zendesk::search` — Zendesk's search across tickets, users, organizations and groups.
- `zendesk::views::list` — the person's active views; `complete` is false past 2000.
- `zendesk::views::tickets` — the tickets in one view, in its order.
- `zendesk::users::get` — one user: contact details, role, organization, agents' notes.
- `zendesk::ticket-fields::list` — the account's ticket fields and the choices of their drop-downs.
- `zendesk::macros::list` — the macros the person can use; `complete` is false past 2000.
- `zendesk::macros::apply` — apply a macro to a ticket and save it. A write.
- `zendesk::api::read` — any other GET of Zendesk's Support API v2.
- `zendesk::api::write` — any other POST, PUT, PATCH or DELETE of Zendesk's Support API v2. A write.
- `zendesk::api-tokens::list` — the account's API tokens, never their values.
- `zendesk::api-tokens::create` — refuses with `NotOffered`: Zendesk stopped creating API tokens; use `zendesk::oauth-clients::create`.
- `zendesk::api-tokens::update` — describe an API token, or turn it off or on. A write.
- `zendesk::api-tokens::delete` — turn an API token off and remove it. A write.
- `zendesk::oauth-clients::list` — the account's OAuth clients, never their secrets.
- `zendesk::oauth-clients::create` — create an OAuth client kept in the secret store; refuses with `NotOffered` until connect can.
- `zendesk::oauth-clients::update` — rename an OAuth client or change where it sends people back. A write.
- `zendesk::oauth-clients::new-secret` — give an OAuth client a new secret, kept in the secret store; refuses with `NotOffered` until connect can.
- `zendesk::oauth-clients::delete` — remove an OAuth client and every sign-in through it. A write.
- `zendesk::oauth-tokens::list` — the sign-ins OAuth clients hold: the person's own, or with `all` every user's (admins). Never a token.
- `zendesk::oauth-tokens::revoke` — end one sign-in. A write.
- `zendesk::webhooks::signing-secret` — keep a webhook's signing secret in the secret store; refuses with `NotOffered` until connect can.
- `zendesk::reports::get` — an Explore report's tables; refuses with `NotOffered` (route: the browser worker).
- `zendesk::billing::get` — the plan, seats and renewal; refuses with `NotOffered` (route: the browser worker).
- `zendesk::conversations::list`, `zendesk::conversations::reply` — messaging and live chat; refuse with `NotOffered` (route: Sunshine Conversations as a second service).
- `zendesk::tickets::viewers` — who else has a ticket open; refuses with `NotOffered` (route: the browser worker).
- `zendesk::apps::read` — a Marketplace sidebar app's panel; refuses with `NotOffered` (route: the browser worker).
- `zendesk::me::password::change` — change the password to one named by `secret://`; refuses with `NotOffered` until connect can.
- `zendesk::calls::place`, `zendesk::me::two-factor::set-up` — refuse with `NotOffered`: a call is audio and a second factor is the person's own device.
