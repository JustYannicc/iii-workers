---
name: access
description: >-
  Check whether the private team access service is ready when a client cannot sign in or use a key.
---

# access

Access verifies client keys and resolves team membership. The engine can check readiness without receiving a person's credentials.

## When to Use

- Check readiness after a restart or when several clients lose access.
- Distinguish a worker that lost its database lease from a client that needs to sign in again.

## Boundaries

Never put a key, device code, identity token or session in a function call. Provisioning belongs to the directory service. Key management and verification use private connections. A ready worker does not establish that a particular caller is authorized.

## Functions

- `access::status` — Read `ready` to check the current database lease and directory.
- `access::enrollment::daily` — Internal daily headcounts for reporting workers. Agents cannot call it.
