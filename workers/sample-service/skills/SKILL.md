---
name: sample-service
description: >-
  Lists the items of a person's Sample Service account and orders an item once the person approves exactly that order, for any of their connected Sample Service accounts, and tells automations when an item is created, changed or deleted. Use it when a person asks about their Sample Service items or wants to order one, or an automation should start from a change.
---

# sample-service

This worker turns Sample Service into functions. Each read or order uses one Sample Service account that a person connected through `connect` by picking its API key from the secret store; the worker itself holds no key. A person can connect several accounts and give each a name, such as `personal` and `work`. Listing and ordering take that name as `account`, and use the default account when it is left out.

It needs `connect` running on the same engine and at least one connected Sample Service account.

## When to Use

- A person asks what items they have in Sample Service: `sample-service::items::list`.
- A person has more than one Sample Service account and names which one: pass it as `account`.
- A person asks to order an item: `sample-service::orders::place`, with `total` as the item's price from `sample-service::items::list` times `quantity`. It waits for the person to approve exactly that order; do not change its arguments after asking.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can link a key.
- An automation should start when an item changes: observe `sample-service::on-item-changed`, never poll `sample-service::items::list`.

## Boundaries

- It cannot connect an account. A person links a key on the Accounts page in iii's console (`connect::accounts::link` answers that page alone). Never ask anyone to paste a key into a chat.
- It orders only after the person approves exactly that order in approval-gate. `NeedsPersonApproval` says why in `reason`: `not_allowed`, `allow_used` and `arguments_changed` mean ask again with the arguments the person should approve; `no_gate` and `gate_without_receipts` mean no ordering works on this deployment.

## Functions

- `sample-service::items::list` — one page of at most `limit` items (default 20). For the whole list pass `next_cursor` back as `cursor` on the same account until it is `null`. If you stop earlier, say there is more. For `UnexpectedAnswer` try a smaller `limit`.
- `sample-service::orders::place` — orders `quantity` of `item` for `total`; runs once, after the person approves exactly that call.
- `sample-service::on-item-changed` — the item event: observe it, never call it (only sample-service does).

## Observing events

`sample-service::on-item-changed` is called once per item created, changed or deleted in any connected account, with `account`, `kind`, `item_id`, `at` and `event_id`, never the item's contents: pass `account` to `sample-service::items::list` to read it. Filter on `input.account` and `input.kind` to receive only what you act on.

While something observes, each account has its own cursor and wait between looks (`poll_seconds`, 60 by default). A refusal backs off that account alone. An event can come twice: act once per `event_id`. A subscriber that was away while others observed misses what they got; read the current items after a long absence.

```ts
worker.registerFunction("inbox::on-item-created", async ({ input }) => {
  await note(input.account, input.item_id);
  return null;
});
worker.observe(
  {
    function_id: "sample-service::on-item-changed",
    filters: {
      "input.account": { $eq: "work" },
      "input.kind": { $eq: "created" },
    },
    capture: ["input"],
  },
  "inbox::on-item-created"
);
```
