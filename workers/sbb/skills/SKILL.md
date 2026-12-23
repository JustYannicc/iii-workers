---
name: sbb
description: >-
  Use for SwissPass sign-in on the SBB Connections row and to explain unavailable SBB account operations. Public timetables and fares are handled by swiss-open-data.
---

# sbb

The person can sign in with SwissPass from the SBB row in Connections. Account operations below still fail with `NeedsAnotherRoute` even after sign-in. Never ask the person to sign in again to fix that failure.

## When to Use

- For sign-in, have the person sign in through SwissPass in the private SBB tab until SBB is back. The account then connects by itself; “I'm signed in” beside it in Connections is there in case it does not.
- For tickets, travelcards and EasyRide, explain that the worker cannot yet read or change them. Use SBB’s site or app directly.

## Boundaries

- Timetables, departures, delays, public fares and disruptions are `swiss-open-data::transit::*`.
- Purchases, refunds, claims, reports and EasyRide check-in are unavailable. No approval is spent.
- EasyRide check-in and check-out are valid only from the traveller's phone; a server cannot do them.
- Showing a ticket at inspection is the traveller's (`NotPossible`); a ticket's PDF is valid printed.

## Functions

- `sbb::tickets::list` — tickets and passes bought, with validity and price
- `sbb::tickets::document` — a ticket's PDF, or its receipt
- `sbb::tickets::quote` — exactly what a purchase would buy, and its total, as a quote
- `sbb::tickets::buy` — buy what a quote describes, once a person allowed this very call
- `sbb::refunds::quote` — whether a ticket can be refunded, for how much, as a quote
- `sbb::tickets::refund` — refund what a refund quote describes, once a person allowed it
- `sbb::tickets::present` — show a ticket at inspection (not possible; says what to use)
- `sbb::offers::list` — what SBB sells the person for a journey, with their travelcards
- `sbb::travelcards::list` — travelcards on the SwissPass and their validity
- `sbb::profile::get` — the person's details and SwissPass number
- `sbb::travellers::list` — the companions tickets can be bought for
- `sbb::payment-methods::list` — how the account pays (never full card numbers)
- `sbb::favourites::list` — journeys saved in the app
- `sbb::parking::quote` — a quote for P+Rail parking at a station
- `sbb::parking::buy` — buy what a parking quote describes, once a person allowed it
- `sbb::compensation::claim` — claim compensation for a train an hour or more late
- `sbb::lost-property::report` — report something lost on a train or at a station
- `sbb::easyride::trips` — EasyRide trips and what each cost
- `sbb::easyride::status` — whether EasyRide is checked in now
- `sbb::easyride::check-in` — start an EasyRide trip from the phone
- `sbb::easyride::check-out` — end it
- `sbb::on-ticket-bought` — event: a ticket was bought on the account
- `sbb::on-travelcard-expiring` — event: a travelcard runs out in 30, 7 or 1 days
- `sbb::on-journey-disrupted` — event: a journey the person holds a ticket for is disrupted

## Observing events

`sbb::on-ticket-bought`, `sbb::on-travelcard-expiring` and `sbb::on-journey-disrupted` carry the ticket, the travelcard with `days_left`, and the ticket's journey with the disruption and its `lines`. The worker does not raise these events yet.

```ts
worker.registerFunction("myapp::on-sbb-card", async ({ input }) => {
  await remind(`${input.travelcard.product} runs out on ${input.until}`);
  return null;
});
worker.observe(
  {
    function_id: "sbb::on-travelcard-expiring",
    filters: { "input.days_left": { $lte: 7 } },
  },
  "myapp::on-sbb-card"
);
```
