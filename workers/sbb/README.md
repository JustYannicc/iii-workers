# sbb

A person's own SBB account as functions on the engine: the tickets they bought, their travelcards, profile, companions and payment methods, and what buying a ticket and EasyRide will need. SBB's APIs ([developer.sbb.ch](https://developer.sbb.ch), B2P and OSDM ticketing) are for contracted resellers, with a contract and a deposit; none reads or acts on a customer's own account. So the worker reads what SBB's own website shows a signed-in person, with the calls the website's pages make. Every other account operation fails with `NeedsAnotherRoute` even after sign-in. What no route can do fails with `NotPossible`.

Public timetables, real time, fares and disruptions need no account and are the [`swiss-open-data`](https://github.com/JustYannicc/iii-workers/tree/main/workers/swiss-open-data) worker's, which this worker's links point at; it lands first.

**iii's stock workers.** Nothing on iii or its registry covers SBB or rail tickets. Buying goes through iii's stock [`approval-gate`](https://github.com/iii-hq/workers/tree/main/approval-gate): `sbb::tickets::buy` is not open to agents, and its input holds the exact journey, product, class and price, so the approval shows what will be bought and what it costs.

## Install

```sh
iii call compose::add worker=sbb worker=swiss-open-data worker=connect worker=web-sessions worker=browser
```

On the Connections page, choose **Sign in** for SBB. Sign in with SwissPass in the private browser tab and return to SBB before continuing. [Web sessions](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) keeps the session. It opens the home page and checks for the account menu, which the site's own script draws once the page holds the person's token. A visitor gets a sign-in button in its place. The check has been tested against that markup, not with a real SwissPass account.

An account connected before this worker read anything was signed in for fewer of SBB's hosts, and web-sessions never sends a session to a host it was not signed in for. Remove it on the Connections page, restart this worker and sign in again. Until then web-sessions refuses the site's new description, which this worker's log says, and the reads fail. web-sessions has to be updated before this worker: one that does not know its contract 6 refuses the description too.

**The reads have not been tried with an account.** They are built from the scripts of SBB's own website, read signed out on 26 December 2026. Nobody has seen what SBB answers a person who is signed in. An answer in another shape than this worker reads fails with `UnexpectedAnswer`, which names the fields and never what they held. It is never shown as an empty list. Tickets, a ticket's PDF, travelcards, the profile, companions and payment methods are read. Nothing is bought, refunded or changed, and no events are raised.

## Quickstart

```sh
iii call sbb::tickets::list from=2026-12-01
iii call swiss-open-data::transit::journeys from=Bern to=Lausanne limit=1
iii call sbb::offers::list journey='{"from":"Bern","to":"Lausanne","departure":"2026-12-11T08:32:00+01:00"}'
# NeedsAnotherRoute: SBB offers no API for the person's own offers for a journey; it needs
# a web operation on sbb.ch that this worker does not support, even after sign-in
```

## Configuration

The SBB login is an account in [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) of the kind "signed in on the web", named by each function's `account`. Two settings, in the entry `default-sbb` in the default Compose namespace (`sbb` when started directly) of iii's configuration worker:

| Setting | Default | What it does |
| --- | --- | --- |
| `language` | `en` | The language SBB's names of tickets, travelcards and payment methods come in: `de`, `en`, `fr` or `it` |
| `quote_minutes` | `10` | How long a quote from `sbb::tickets::quote`, `sbb::parking::quote` or `sbb::refunds::quote` holds |

**In the deployment's approval-gate,** put each function that spends money or sends something in the person's name in `always_ask`, so no mode or grant lifts the person's approval: `sbb::tickets::buy`, `sbb::parking::buy`, `sbb::tickets::refund`, `sbb::compensation::claim`, `sbb::lost-property::report`, `sbb::easyride::check-in`.

## What the reads give

| Function | Returns | From the website's query |
| --- | --- | --- |
| `sbb::tickets::list` | Orders and subscriptions, with route, validity, price, travellers, state and how much was refunded. A travelcard SBB blocked is `blocked`. A ticket whose travel days have to be activated before use says how many are left in `travel_days`, and is never called valid. `from` and `to` are Swiss days; left out, a year back and 90 days ahead, as SBB's page asks, and it is not known which of a ticket's dates SBB goes by | `ordersAndSubscriptionsSummary` |
| `sbb::tickets::document` | The PDFs of an order's tickets and reservations, as base64 with their type, or with `kind: receipt` the purchase receipt of a travelcard. The PDF of a ticket whose travel days have to be activated is a sales receipt, not a ticket, and comes only as one. The PDF of a ticket that SBB marks as refunded, exchanged or the like, even in part, is not given; the order on sbb.ch may still offer it. `NoDocument` when there is none, as for insurance papers; for other orders the website links the receipt on another site, which this worker does not follow | `orderDetail`, then `orderReceiptDocuments` |
| `sbb::travelcards::list` | Each travelcard's name, kind, class, route or zones, and validity, and where SBB says so whether it is cancelled, unpaid or still to be activated. A cancelled Half Fare PLUS ends the day it was cancelled to | `travelcardsSummary` |
| `sbb::profile::get` | Name, customer number, postal address and language | `user` |
| `sbb::travellers::list` | Companions by name, with SBB's codes for their travelcards. SBB gives them no id | `user` for the person's role, then `coTravellers` |
| `sbb::payment-methods::list` | Saved cards, TWINT, invoice and vouchers, with the last four digits at most, the month a card runs out, and which is the default | `user` for the person's role, then `paymentData` |

What SBB does not say is null or left out, and each function's description says which: whether a ticket was used, the class of a ticket bought once, whether a travelcard renews by itself, and which payment method EasyRide uses. Birth dates, email addresses, phone numbers and the SwissPass card's number are never asked for.

SBB's API takes calls that spend money or change the account at the same address. The worker sends only the fixed queries in [`src/queries.ts`](https://github.com/JustYannicc/iii-workers/blob/main/workers/sbb/src/queries.ts), none built from a call's input, and a test holds that each of them only reads.

They fail with web-sessions' own failures (`NeedsPerson` when the person has to sign in, `TooFast`, `SiteUnavailable` and the others), `SbbRefused` when SBB answers with a failure, whose words are not passed on, and `UnexpectedAnswer`. A read takes ten seconds or more, since web-sessions opens a tab and keeps a person's pace, and one that asks SBB twice takes twice that.

## What a person can do in the SBB app

| Through an open API | Read on the website | Through another route | Not possible |
| --- | --- | --- | --- |
| 6, in `swiss-open-data` | 6 functions | 14 functions, 3 events | 1 |

**Through an open API (6):** these are public, so they are `swiss-open-data`'s.

| Capability | Function |
| --- | --- |
| Timetable: journeys from A to B with real-time changes | `swiss-open-data::transit::journeys` |
| A station's departures | `swiss-open-data::transit::departures` |
| A train's stops and where it is | `swiss-open-data::transit::trip` |
| A journey's ticket price, with and without Half Fare | `swiss-open-data::transit::fare` |
| Disruptions and works | `swiss-open-data::transit::disruptions` |
| Find a station | `swiss-open-data::transit::stations` |

**Read on the website, signed in (6):**

| Capability | Function |
| --- | --- |
| The tickets and passes bought | `sbb::tickets::list` |
| A ticket's PDF, or a travelcard's receipt | `sbb::tickets::document` |
| Travelcards on the SwissPass and their validity | `sbb::travelcards::list` |
| The person's profile and customer number | `sbb::profile::get` |
| Travel companions | `sbb::travellers::list` |
| Payment methods | `sbb::payment-methods::list` |

**Through another route (14 functions, 3 events), each failing with `NeedsAnotherRoute`:**

| Capability | Function | Route |
| --- | --- | --- |
| The person's own offers for a journey: Supersaver, day passes, upgrades, seat reservations, bike and dog day passes, priced with their travelcards | `sbb::offers::list` | Web |
| Buy a ticket, a reservation or a day pass | `sbb::tickets::quote`, then `sbb::tickets::buy` | Web |
| Refund a ticket | `sbb::refunds::quote`, then `sbb::tickets::refund` | Web |
| Saved journeys | `sbb::favourites::list` | Web |
| Park at a station (P+Rail) | `sbb::parking::quote`, then `sbb::parking::buy` | Web |
| Claim compensation for a late train | `sbb::compensation::claim` | Web |
| Report something lost | `sbb::lost-property::report` | Web |
| EasyRide trips and what each cost | `sbb::easyride::trips` | Web |
| Whether EasyRide is checked in now | `sbb::easyride::status` | Phone |
| EasyRide check-in | `sbb::easyride::check-in` | Phone |
| EasyRide check-out | `sbb::easyride::check-out` | Phone |
| Told when a ticket is bought (event) | `sbb::on-ticket-bought` | Web |
| Told when a travelcard is about to run out (event) | `sbb::on-travelcard-expiring` | Web |
| Told when a journey with a ticket is disrupted, as the app's journey alerts do (event) | `sbb::on-journey-disrupted`, joining the tickets with `swiss-open-data::on-disruption` | Web |

- **Web:** nothing in this worker does it yet. Web sessions keeps the session of sbb.ch. When it ends, the person may need to sign in with SwissPass again. Only the home page and its English address may be opened, and only the address of the person's token and SBB's API called. Web sessions fetches the token and adds it to each query from inside the site's page, so this worker never holds it.
- **Saved journeys:** the website keeps single trips on a date, mixed with the orders of a period. Those are not the journeys saved in the app, which this function promises.
- **Phone:** EasyRide records a trip from the phone's location and motion sensors, so a check-in is valid only from the phone the traveller carries. The route is the SBB app on that phone, driven where the person is; a server cannot check anyone in or out. Checking in starts a trip that costs money, so it needs approval like buying.
- **Events** carry the ticket, the travelcard with `days_left`, or the ticket's journey with the disruption. The worker does not raise these events yet.

**Not possible (1):**

| Capability | Function | Instead |
| --- | --- | --- |
| Show a ticket at inspection | `sbb::tickets::present` | The traveller shows their SwissPass card or the app; a ticket's PDF from `sbb::tickets::document` is valid printed, a receipt is not |

## Buying a ticket

1. `swiss-open-data::transit::journeys` to pick the journey, and `sbb::offers::list` for what SBB offers the person on it (it reads their travelcards, so it asks for approval too).
2. `sbb::tickets::quote` with the journey and the offer: a quote of exactly what will be bought (journey, product, class, travellers) and the total, with when it expires. It changes nothing at SBB.
3. `sbb::tickets::buy` with that quote's fields, all but `expires`. The call stops at `approval-gate`, which shows the person one line from the call's describe function (what, from which account, for how much). It buys only on the person's approval of exactly this call, once ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)); otherwise it fails with `NeedsPersonApproval` and its reason. The quote is spent once, unexpired and unchanged; otherwise `QuoteRefused` with its reason (`unknown`, `used`, `expired`, or `changed`, naming the fields).

A write refuses a call with a field it does not take, names the field and changes nothing.

P+Rail parking works the same way, with `sbb::parking::quote` and `sbb::parking::buy`, and so does a refund, with `sbb::refunds::quote` (the ticket, what SBB pays back and its fee) and `sbb::tickets::refund`. A compensation claim, a lost-property report and an EasyRide check-in need the person's approval of exactly that call too, without a quote.

Each of these operations, buying included, currently stops at `NeedsAnotherRoute`, even with a signed-in session. No approval is spent.

## Permissions

Open to agents: `sbb::tickets::present` (it always refuses) and the describe lines (`…::describe`, which only say what a call would do). Every other function reads the person's account (tickets, travelcards, profile, companions, payment methods, saved journeys, travels, and offers priced with their travelcards) or acts in their name (buy, refund, parking, compensation, lost property, EasyRide check-in and check-out), and needs approval. Denied: `sbb::on-config-change` (the configuration worker runs it). The three events are private: only the worker raises them, and a chat may observe them.

## Observability

One wide event per call, with the function and whether it was refused. The answers hold the person's tickets, travels and payments, so the worker sets `III_DISABLE_TRACE_PAYLOADS=1` and keeps inputs and outputs out of the engine's traces.
