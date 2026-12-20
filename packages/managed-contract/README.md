# managed-contract

The ordinary Gateway and the managed worker share these definitions without importing each other's runtime.

## Status

`managed-contract/status` exports the read-only `pools::status` contract. It takes an empty object and returns protocol version 1, a readiness flag and an optional reason. Only `starting`, `access_unavailable`, `ledger_unavailable`, `draining` and `stopped` are valid reasons. The decoder rejects extra fields, including counts, account identifiers and lease details. Readiness can prevent forwarding. Every request still needs its own authorization.

## Routes

`managed-contract/routes` lists the exact POST targets, bearer requirements, request and reply limits in bytes and deadlines in milliseconds. `handoverRoute` returns the matching row or `undefined`. `isHandoverPath` tests the same exact match. Neither normalizes paths, strips queries nor decodes escapes.

A row reserves a path without enabling it. A closed route returns an empty 404 for a valid request. The Gateway enforces the reply limit before passing a response to its client. The ordinary limit is 16 KiB and the model policy limit is 64 KiB.
