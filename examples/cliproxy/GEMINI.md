# Gemini Developer API

This optional route uses the official [Gemini Developer API](https://ai.google.dev/api/generate-content) for an organization's own application. It is not a subscription route. It does not use Google AI Ultra, Antigravity, browser cookies or personal sign-in. The operator must verify the [terms](https://ai.google.dev/gemini-api/terms), billing, region, model availability and permission to use the API for the intended application. Do not resell access or expose the private socket to clients.

Use **one dedicated paid project** for this provider and pool. All its traffic must pass through the same durable reservation store. Google applies [rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) per project, not per key. A key does not prove project identity, billing status or available capacity. The operator supplies those facts. `paidTier: true` is an explicit assertion, not a provider lookup. Do not share this project with another pool or use the same key in different slots.

## Enrollment

Follow the [private socket and grant requirements](README.md#metered-service-accounts). The accounts file contains no credentials or references. For example, these limits are illustrative, not a provider quota:

```json
[
  {
    "account": "slot-a",
    "provider": "gemini-api",
    "service": true,
    "shared": true,
    "bucket": "project-a",
    "maxStreams": 2,
    "models": [
      { "model": "gemini-3.6-flash", "aliases": [], "restriction": null }
    ],
    "metered": {
      "currency": "USD",
      "paidTier": true,
      "account": {
        "requestsPerMinute": 2,
        "inputTokensPerMinute": 2097152,
        "requestsPerDay": 40,
        "monthlyMicros": 10000000
      },
      "project": {
        "requestsPerMinute": 4,
        "inputTokensPerMinute": 4194304,
        "requestsPerDay": 80,
        "monthlyMicros": 20000000
      }
    }
  }
]
```

In a managed release, grant only `pools` access to the [restricted service credential](https://ai.google.dev/gemini-api/docs/api-key) at `secret://pool-key.slot-a` and the activation record at `secret://pool.slot-a`. Use the literal `empty` for a new activation. There is no managed service enrollment route in this release. A valid grant and a confirmed empty activation allow the proxy to report configured ceilings without calling the provider. A draft can include this disconnected slot. It cannot serve requests until enrolled. Do not expose the private socket to work around this limit.

In the legacy layout only, an operator must approve the slot on the gateway and pre-grant the gateway access to the [restricted service credential](https://ai.google.dev/gemini-api/docs/api-key) at `secret://pool-key.slot-a` and the activation record at `secret://pool.slot-a` (initial value `empty`). Only a verified administrator can request enrollment through the gateway, by slot name. An empty activation with a valid grant permits enrollment but not inference. The offline check verifies key format and activation binding, not provider acceptance.

## Rotation and recovery

By default a slot is active. A missing or malformed active grant, or an enrolled slot whose key or configuration changes unexpectedly, fails readiness for the pool. This blocks dispatch **and admin enrollment**. Liveness does not imply readiness. Use the same procedure for planned rotation and for recovery after an unexpected change:

1. Leave the activation record accessible to the writer (Pools in the managed layout). Set `inactive: true` on the service slot in the trusted inventory shared by the writer and proxy. Preserve the slot ID, pool, limits and reservation store. Restart with this inventory before replacing a planned grant. Editing the file alone does not retire the slot.
2. Confirm a successful inactive startup. The writer must verify the matching inventory and current lease, then conditionally clear the old activation to `empty`. The inactive slot requires no service key read, cannot enroll or dispatch and contributes no capacity. If invalidation cannot be confirmed, stop here.
3. Replace the service grant only after this confirmation. Restore the active configuration and restart. Confirm readiness with the slot disconnected, then use administrator enrollment only in a layout that offers it. In this managed release keep the slot inactive if it needs enrollment. For permanent retirement, revoke the service key and leave the slot inactive instead.

Keep the activation record and its consumer grant while the slot remains configured. Retain the inactive slot and all eight accounting windows until the last applicable charge and reservation expires. Across both transitions the writer must preserve outstanding debits and pending reservations, including those for the shared project. Never clear the reservation store to restore readiness.

## Admission and charges

Clients explicitly request `gemini-api/gemini-3.6-flash`. Only the gateway can authorize an attempt. It must verify the caller, model policy, slot and lease, and durably reserve **all eight limits** before dispatch. The proxy accepts only provider `gemini-api` and model `gemini-3.6-flash`, without aliases. Never retry a metered attempt, or select it on failure of another route.

All slots must have the same opaque project label and identical project ceilings, including inactive slots. A second key adds no project capacity. Within a pool and provider, shared reservation IDs are `project:rpm`, `project:tpm`, `project:rpd` and `project:usd`, independent of the label. Account IDs use `account:<slot>:` and the same suffixes. Admission must refuse missing charged slots rather than treating a rename as fresh capacity.

The inventory reports local ceilings, **not** a live balance. Deduct outstanding and settled reservations until reset, even after a fresh snapshot. Hold in-flight work across a boundary. Requests and input tokens reset at UTC minute boundaries, daily requests at midnight in `America/Los_Angeles`, and monthly spend at 00:00 UTC on the first. The daily period can be 23 or 25 hours. These local limits do not predict every provider throttle.

Reserve at least one request, 1,048,576 input tokens and 2,064,384 USD micros per attempt. One USD is 1,000,000 micros. This conservative example uses the [model limits](https://ai.google.dev/gemini-api/docs/models/gemini-3.6-flash) and a [standard price](https://ai.google.dev/gemini-api/docs/pricing) ceiling of USD 1.50 per million input tokens and USD 7.50 per million output tokens, including up to 65,536 output tokens with thinking. Verify applicable prices before enabling the route. Disable it if prices or limits exceed the reservation. Retain the reservation for uncertain usage. A reservation is not an invoice or an actual cost measurement.

## Transport

Allow only `generativelanguage.googleapis.com` on TCP 443 through the private SOCKS5 socket with remote DNS. No quota probe leaves the process. The executor translates one request and the transport verifies the model in both the body and the URL before attaching the service key. It permits only `POST /v1beta/models/gemini-3.6-flash:generateContent` and `POST /v1beta/models/gemini-3.6-flash:streamGenerateContent?alt=sse`.

The translated body is limited to 1 MiB. Use text, one candidate and optional client-side function declarations. The wire allowlist excludes media, provider-hosted tools such as Search, paid tiers above standard, and explicit cache resources. The executor removes translator-supplied safety overrides, leaving provider defaults in effect. The tests exercise the pinned executor with a synthetic vault, private SOCKS5 socket and local TLS endpoint. They do not establish live entitlement or provider acceptance.
