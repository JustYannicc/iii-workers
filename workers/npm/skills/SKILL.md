---
name: npm
description: Read the saved status of a named or default npm account when checking whether it needs attention in Connections.
---

# npm

Connect holds the account and checks its identity. The npm worker reads the saved result without contacting the registry.

## When to Use

- Check which account is the default or look up a specific account by its Connect label.
- Find out whether a person needs to reopen Connections.

## Boundaries

- For `AccountNotFound`, use an available label or direct the person to the setup link. For `needs_sign_in`, `unchecked` or a check error, direct them to npm in Connections. Never request a token in chat.
- A saved connection does not prove current access or permission to publish. This worker cannot publish or change packages.

## Functions

- `npm::account::status` — read the saved state and last check information for `account`, or the default when omitted.
