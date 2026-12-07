---
name: signalbox-example
description: >-
  Lists the items of a person's Example account, for any of their connected Example accounts. Use it when a person asks about their Example items, or an automation needs them.
---

# signalbox-example

This worker turns Example into functions. Each one acts as one Example account that a person connected through `signalbox-connect` by picking its API key from the secret store; the worker itself holds no key. A person can connect several accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

It needs `signalbox-connect` running on the same engine and at least one connected Example account.

## When to Use

- A person asks what items they have in Example: `example::items::list`.
- A person has more than one Example account and names which one: pass it as `account`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can link a key.

## Boundaries

- It cannot connect an account. A person links a key on connect's page, or names where it is kept with `connect::accounts::link`. Never ask anyone to paste a key into a chat.
- It only reads items.

## Functions

- `example::items::list` — the account's items, at most `limit` of them.
