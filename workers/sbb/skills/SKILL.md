---
name: sbb
description: >-
  A person's own SBB account: tickets bought, travelcards, their own offers, buying or refunding a ticket, and EasyRide trips, check-in and check-out. Use it when the question is about what the person holds or does with SBB; public timetables and fares are swiss-open-data's.
---

# sbb

The person's own SBB account. SBB has no API for a customer's account, so each function needs the person's signed-in pages on sbb.ch or the SBB app on their phone, and fails with `NeedsAnotherRoute` naming which. Tell the person which route is missing rather than trying something else. Buying spends money: it takes a quote, and only a person's approval of that very call lets it run.

## When to Use

- "Which tickets do I have for tomorrow?" — `sbb::tickets::list`.
- "Is my GA still valid?" — `sbb::travelcards::list`.
- "Buy me a ticket to Lausanne on the 8:32" — `swiss-open-data::transit::journeys`, then `sbb::offers::list`, then `sbb::tickets::quote` with the offer, then `sbb::tickets::buy` with the quote.
- "What did EasyRide charge me this week?" — `sbb::easyride::trips`.
- "Check me in" — `sbb::easyride::check-in`, done by the phone the person carries.

## Boundaries

- Timetables, departures, delays, public fares and disruptions are `swiss-open-data::transit::*`; use those for anything that needs no account.
- `sbb::tickets::buy` takes a quote from `sbb::tickets::quote` and buys exactly it, only on the person's approval of exactly that call: `NeedsPersonApproval` otherwise, `QuoteRefused` when the quote was used, expired or changed. Ask for a new quote and the person's approval again rather than retrying. `sbb::tickets::refund` works the same way with a quote from `sbb::refunds::quote`; a compensation claim, a lost-property report and an EasyRide check-in need the person's approval too.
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

`sbb::on-ticket-bought`, `sbb::on-travelcard-expiring` and `sbb::on-journey-disrupted` carry the ticket, the travelcard with `days_left`, and the ticket's journey with the disruption and its `lines`. Nothing in this worker raises them without a signed-in SBB session. Observe one to act without polling: file a receipt, remind before a card lapses, suggest another train.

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
