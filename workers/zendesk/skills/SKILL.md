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
- Someone wants a standard answer: `zendesk::macros::list`, `zendesk::macros::preview` to see what it would send, then `zendesk::macros::apply` with that answer as it is. With anything in `left_out`, a person applies the macro in Zendesk.
- A ticket of type `problem` is to be solved: count its unsolved incidents with `zendesk::api::read` `/api/v2/tickets/{id}/incidents.json` and give them as `incidents_now`, since Zendesk solves them all with it.
- A custom field's id or allowed values are needed: `zendesk::ticket-fields::list`.
- A customer's screenshot or file matters: `zendesk::attachments::download`. To send one: `zendesk::uploads::create`, then pass its token as `upload`, with the `file_name` it answered, to `zendesk::comments::create` within 60 minutes. Refused with `not_found` for a file: upload it again.
- Anything else to read in Zendesk's Support API (organizations, groups, SLA policies, triggers, satisfaction ratings): `zendesk::api::read` with the path from Zendesk's API reference. Merging or deleting a ticket, bringing one back, side conversations, organizations, a view's or macro's title, suspended tickets: `zendesk::api::write`, which takes only the writes the README lists.
- Someone asks which API tokens or OAuth apps reach their Zendesk, or wants one removed: `zendesk::api-tokens::list`, `zendesk::oauth-clients::list`, `zendesk::oauth-tokens::list`, and their `delete` or `revoke`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.
- A function fails with `NotOffered`: it is not carried out yet, or cannot be; tell the person its `route`, and do not try `zendesk::api::*` instead.

## Boundaries

- It cannot connect an account. A person signs in on connect's page; never ask for a password or token in a chat.
- Every function that writes acts in the person's name and runs only once they approved exactly that call; without it, it fails with `NeedsPersonApproval`. A public reply reaches a customer by email, and any change to a ticket can mail somebody.
- The person reads names, not numbers, so a call on a ticket takes `subject_now`, `requester_now` and, when anybody is copied in or follows it, `cc_now` and `followers_now`; `zendesk::api::write` takes them in `now`, as its README lists; removing or changing an API token or OAuth client takes what it is called now; setting an agent, a group or a custom field takes its email, name or title too. When Zendesk has it otherwise it fails with `NotWhatWasApproved` and changes nothing: read it again and ask anew. A call too long for the 256 characters the person is shown is refused, and so is a `{{placeholder}}` or a `{% tag %}`.
- Zendesk's search returns at most 1000 results across pages; narrow the query rather than paging far.
- It carries out what lives under `/api/v2` of the account's subdomain: Support, and through `zendesk::api::read` the Help Center's articles and Talk's call logs. Explore reports, billing, messaging and live chat, who is viewing a ticket and sidebar apps have functions that refuse with `NotOffered` and name their route.
- A new address in `redirect_uris` is https, or http on localhost, with a host in other than plain letters in its `xn--` form.
- It never creates or shows a credential: creating an OAuth client, a new client secret and a webhook's signing secret refuse until connect can put them straight into the secret store. Zendesk no longer creates API tokens at all, and turns the rest off on 2027-04-30.
- Removing the OAuth client or sign-in connect itself uses for this Zendesk ends this account's connection until someone signs in again.
- `zendesk::api::*` take paths under `/api/v2` only and return Zendesk's answer untyped, with its credentials blanked; prefer a typed function when one fits. People, triggers, automations, webhooks and settings are a person's to change in Zendesk.
- A write refuses a call with a field it does not take ("it takes no field …") and changes nothing: correct the name and call again.
- `blanked: true` on a downloaded file: something in it was changed on the way, so it is not byte for byte Zendesk's. Tell the person, and never upload it in place of the original.

## Functions

- `zendesk::me::get` — the connected person's own Zendesk user and role.
- `zendesk::tickets::list` — the tickets the person can see, newest change first, by cursor; archived ones only through search.
- `zendesk::tickets::get` — one ticket with every field a person sees on it.
- `zendesk::tickets::create` — open a ticket, for the person or a requester by user id or email. A write.
- `zendesk::tickets::update` — change status, priority, type, assignee, group, tags, subject, due date or custom fields; one of several options that holds any needs them all in `value_now`, as `zendesk::tickets::get` gives them. A write.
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
- `zendesk::macros::preview` — what a macro would do to a ticket, changing nothing.
- `zendesk::macros::apply` — do what the preview said, and save the ticket. A write.
- `zendesk::api::read` — any other GET of Zendesk's Support API v2.
- `zendesk::api::write` — one of the writes the README lists. After a view or a macro, `who_may_use_it` other than `as_before` is something to tell the person. A write.
- `zendesk::api-tokens::list` — the account's API tokens, who made each and when it was last used, never their values.
- `zendesk::api-tokens::create` — refuses with `NotOffered`: Zendesk stopped creating API tokens; use `zendesk::oauth-clients::create`.
- `zendesk::api-tokens::update` — describe an API token, or turn it off or on. A write.
- `zendesk::api-tokens::delete` — turn an API token off and remove it, for good. A write.
- `zendesk::oauth-clients::list` — the account's OAuth clients, never their secrets.
- `zendesk::oauth-clients::create` — create an OAuth client kept in the secret store; refuses with `NotOffered` until connect can.
- `zendesk::oauth-clients::update` — rename an OAuth client or change where it sends people back: `redirect_uris` is the whole new list. Its kind and the agent it acts as may be reset. A write.
- `zendesk::oauth-clients::new-secret` — give an OAuth client a new secret, kept in the secret store; refuses with `NotOffered` until connect can.
- `zendesk::oauth-clients::delete` — remove an OAuth client and every sign-in through it, for good. A write.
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
- `zendesk::on-ticket-changed` — observe it to hear of a ticket that arrived or changed; only the worker calls it.

## Observing events

The event is off until a person turns on **Report ticket changes** in the worker's settings, which the owner of the Zendesk account has to agree to first. Until then observing it fails with `SWITCHED_OFF`: tell the person, and don't poll a list in its place. Once it is on, observe it again.

Observe `zendesk::on-ticket-changed` rather than polling a list. It is called once per ticket that arrived or changed in a connected account, up to `pollSeconds` (60) after it, with `account`, `ticket_id`, `kind` (`created`, `solved`, `closed`, `reopened`, or `changed` for the rest), `status`, `at` and `event_id`. It holds no word of the ticket: read it with `zendesk::tickets::get`, passing `ticket_id` as `id`. For "a ticket came in" filter on `created`. One event a look stands for all that happened to a ticket since the last one, and the account's own triggers and automations count as changes. It doesn't say who changed it, so a subscriber that writes to the ticket is called again: check first whether the work is done. Deleted tickets are not reported. One can come twice: act once per `event_id`.

```ts
worker.observe(
  {
    function_id: "zendesk::on-ticket-changed",
    filters: { "input.kind": { $eq: "created" } },
    capture: ["input"],
  },
  "triage::on-ticket"
);
```
