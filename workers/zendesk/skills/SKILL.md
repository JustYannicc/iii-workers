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
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

- It cannot connect an account. A person signs in on connect's page; never ask for a password or token in a chat.
- Every function that writes acts in the person's name and needs approval; a public reply reaches a customer by email.
- Zendesk's search returns at most 1000 results across pages; narrow the query rather than paging far.
- It covers what lives under `/api/v2` of the account's subdomain: Support, and through `zendesk::api::read` the Help Center's articles and Talk's call logs. Messaging and live chat (another API and key), Explore reports (no API) and placing calls are not here.
- `zendesk::api::*` take paths under `/api/v2` only and return Zendesk's answer untyped; prefer a typed function when one fits.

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
- `zendesk::views::list` — the person's active views.
- `zendesk::views::tickets` — the tickets in one view, in its order.
- `zendesk::users::get` — one user: contact details, role, organization, agents' notes.
- `zendesk::ticket-fields::list` — the account's ticket fields and the choices of their drop-downs.
- `zendesk::macros::list` — the macros the person can use.
- `zendesk::macros::apply` — apply a macro to a ticket and save it. A write.
- `zendesk::api::read` — any other GET of Zendesk's Support API v2.
- `zendesk::api::write` — any other POST, PUT, PATCH or DELETE of Zendesk's Support API v2. A write.
