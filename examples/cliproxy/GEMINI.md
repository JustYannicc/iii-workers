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

An operator must approve the slot on the gateway and pre-grant the gateway access to the [restricted service credential](https://ai.google.dev/gemini-api/docs/api-key) at `secret://pool-key.slot-a` and the activation record at `secret://pool.slot-a` (initial value `empty`). Only a verified administrator can request enrollment through the gateway, by slot name. A grant alone does not activate the slot. Changing the key or configuration requires enrollment again. Removing the credential grant blocks new dispatches, including those following a successful inventory read. To retire an activation permanently, revoke the key at the provider and remove the activation record as well. Do not re-grant an old key to resume service.

## Admission and charges

Clients explicitly request `gemini-api/gemini-3.6-flash`. Only the gateway can authorize an attempt. It must verify the caller, model policy, slot and lease, and durably reserve **all eight limits** before dispatch. The proxy accepts only provider `gemini-api` and model `gemini-3.6-flash`, without aliases. Never retry a metered attempt, or select it on failure of another route.

All slots must have the same opaque project label and identical project ceilings, including disconnected slots. A second key adds no project capacity. Within a pool and provider, shared reservation IDs are `project:rpm`, `project:tpm`, `project:rpd` and `project:usd`, independent of the label. Account IDs use `account:<slot>:` and the same suffixes. Preserve the pool and slot IDs and reservation store across restarts and rotations. Revoke the grant to retire a slot. Keep the disconnected slot in inventory until all its charges and pending reservations clear. Admission must refuse missing charged slots rather than treating a rename as fresh capacity.

The inventory reports local ceilings, **not** a live balance. Deduct outstanding and settled reservations until reset, even after a fresh snapshot. Hold in-flight work across a boundary. Requests and input tokens reset at UTC minute boundaries, daily requests at midnight in `America/Los_Angeles`, and monthly spend at 00:00 UTC on the first. The daily period can be 23 or 25 hours. These local limits do not predict every provider throttle.

Reserve at least one request, 1,048,576 input tokens and 2,064,384 USD micros per attempt. One USD is 1,000,000 micros. This conservative example uses the [model limits](https://ai.google.dev/gemini-api/docs/models/gemini-3.6-flash) and a [standard price](https://ai.google.dev/gemini-api/docs/pricing) ceiling of USD 1.50 per million input tokens and USD 7.50 per million output tokens, including up to 65,536 output tokens with thinking. Verify applicable prices before enabling the route. Disable it if prices or limits exceed the reservation. Retain the reservation for uncertain usage. A reservation is not an invoice or an actual cost measurement.

## Transport

Allow only `generativelanguage.googleapis.com` on TCP 443 through the private SOCKS5 socket with remote DNS. No quota probe leaves the process. The executor translates one request and the transport verifies the model in both the body and the URL before attaching the service key. It permits only `POST /v1beta/models/gemini-3.6-flash:generateContent` and `POST /v1beta/models/gemini-3.6-flash:streamGenerateContent?alt=sse`.

The translated body is limited to 1 MiB. Use text, one candidate and optional client-side function declarations. The wire allowlist excludes media, provider-hosted tools such as Search, paid tiers above standard, and explicit cache resources. The executor removes translator-supplied safety overrides, leaving provider defaults in effect. The tests exercise the pinned executor with a synthetic vault, private SOCKS5 socket and local TLS endpoint. They do not establish live entitlement or provider acceptance.
