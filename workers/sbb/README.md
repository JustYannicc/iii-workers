# sbb

A person's own SBB account as functions on the engine: the tickets they bought, their travelcards, buying a ticket for a journey, and EasyRide. SBB's APIs ([developer.sbb.ch](https://developer.sbb.ch), B2P and OSDM ticketing) are for contracted resellers, with a contract and a deposit; none reads or acts on a customer's own account. The worker supports sign-in. Other account operations fail with `NeedsAnotherRoute` even after sign-in. What no route can do fails with `NotPossible`.

Public timetables, real time, fares and disruptions need no account and are the [`swiss-open-data`](https://github.com/JustYannicc/iii-workers/tree/main/workers/swiss-open-data) worker's, which this worker's links point at; it lands first.

**iii's stock workers.** Nothing on iii or its registry covers SBB or rail tickets. Buying goes through iii's stock [`approval-gate`](https://github.com/iii-hq/workers/tree/main/approval-gate): `sbb::tickets::buy` is not open to agents, and its input holds the exact journey, product, class and price, so the approval shows what will be bought and what it costs.

## Install

```sh
iii call compose::add worker=sbb worker=swiss-open-data worker=connect worker=web-sessions worker=browser
```

On the Connections page, choose **Sign in** for SBB. Sign in with SwissPass in the private browser tab and return to SBB before continuing. [Web sessions](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) keeps the session. It checks for the account menu shown in [SBB’s signed-in example](https://github.com/sbb-design-systems/lyne-components/blob/main/src/docs/pages/home/home-logged-in.ts). The [signed-out example](https://github.com/sbb-design-systems/lyne-components/blob/main/src/docs/pages/home/home.ts) has the same user icon without the menu. The check has been tested against those examples only.

**Sign-in is the only supported account operation.** The functions below still return `NeedsAnotherRoute` or `NotPossible` after sign-in. No tickets are read, bought or refunded, and no events are raised.

## Quickstart

```sh
iii call swiss-open-data::transit::journeys from=Bern to=Lausanne limit=1
iii call sbb::offers::list journey='{"from":"Bern","to":"Lausanne","departure":"2026-12-11T08:32:00+01:00"}'
# NeedsAnotherRoute: SBB offers no API for the person's own offers for a journey; it needs
# a web operation on sbb.ch that this worker does not support, even after sign-in
```

## Configuration

The SBB login is an account in [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) of the kind "signed in on the web", named by each function's `account`. One setting, in the entry `default-sbb` in the default Compose namespace (`sbb` when started directly) of iii's configuration worker:

| Setting | Default | What it does |
| --- | --- | --- |
| `quote_minutes` | `10` | How long a quote from `sbb::tickets::quote`, `sbb::parking::quote` or `sbb::refunds::quote` holds |

**In the deployment's approval-gate,** put each function that spends money or sends something in the person's name in `always_ask`, so no mode or grant lifts the person's approval: `sbb::tickets::buy`, `sbb::parking::buy`, `sbb::tickets::refund`, `sbb::compensation::claim`, `sbb::lost-property::report`, `sbb::easyride::check-in`.

## What a person can do in the SBB app

| Through an open API     | Through another route  | Not possible |
| ----------------------- | ---------------------- | ------------ |
| 6, in `swiss-open-data` | 19 functions, 3 events | 1            |

**Through an open API (6):** these are public, so they are `swiss-open-data`'s.

| Capability | Function |
| --- | --- |
| Timetable: journeys from A to B with real-time changes | `swiss-open-data::transit::journeys` |
| A station's departures | `swiss-open-data::transit::departures` |
| A train's stops and where it is | `swiss-open-data::transit::trip` |
| A journey's ticket price, with and without Half Fare | `swiss-open-data::transit::fare` |
| Disruptions and works | `swiss-open-data::transit::disruptions` |
| Find a station | `swiss-open-data::transit::stations` |

**Through another route (20 functions, 3 events):**

| Capability | Function | Route |
| --- | --- | --- |
| The tickets and passes bought | `sbb::tickets::list` | Web |
| A ticket's PDF, or its receipt | `sbb::tickets::document` | Web |
| The person's own offers for a journey: Supersaver, day passes, upgrades, seat reservations, bike and dog day passes, priced with their travelcards | `sbb::offers::list` | Web |
| Buy a ticket, a reservation or a day pass | `sbb::tickets::quote`, then `sbb::tickets::buy` | Web |
| Refund a ticket | `sbb::refunds::quote`, then `sbb::tickets::refund` | Web |
| Travelcards on the SwissPass and their validity | `sbb::travelcards::list` | Web |
| The person's profile and SwissPass number | `sbb::profile::get` | Web |
| Travel companions, and buying for them | `sbb::travellers::list`, then `sbb::tickets::buy` | Web |
| Payment methods | `sbb::payment-methods::list` | Web |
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

- **Web:** Web sessions keeps the session for www.sbb.ch only. When that session expires the person may need to sign in with SwissPass again. Only the home page is registered for checking the sign-in. No JSON calls are allowed.
- **Phone:** EasyRide records a trip from the phone's location and motion sensors, so a check-in is valid only from the phone the traveller carries. The route is the SBB app on that phone, driven where the person is; a server cannot check anyone in or out. Checking in starts a trip that costs money, so it needs approval like buying.
- **Events** carry the ticket, the travelcard with `days_left`, or the ticket's journey with the disruption. The worker does not raise these events yet.

**Not possible (1):**

| Capability | Function | Instead |
| --- | --- | --- |
| Show a ticket at inspection | `sbb::tickets::present` | The traveller shows their SwissPass card or the app; a PDF from `sbb::tickets::document` is valid printed |

## Buying a ticket

1. `swiss-open-data::transit::journeys` to pick the journey, and `sbb::offers::list` for what SBB offers the person on it (it reads their travelcards, so it asks for approval too).
2. `sbb::tickets::quote` with the journey and the offer: a quote of exactly what will be bought (journey, product, class, travellers) and the total, with when it expires. It changes nothing at SBB.
3. `sbb::tickets::buy` with that quote's fields. The call stops at `approval-gate`, which shows the person one line from the call's describe function (what, from which account, for how much). It buys only on the person's approval of exactly this call, once ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)); otherwise it fails with `NeedsPersonApproval` and its reason. The quote is spent once, unexpired and unchanged; otherwise `QuoteRefused` with its reason (`unknown`, `used`, `expired`, or `changed`, naming the fields).

P+Rail parking works the same way, with `sbb::parking::quote` and `sbb::parking::buy`, and so does a refund, with `sbb::refunds::quote` (the ticket, what SBB pays back and its fee) and `sbb::tickets::refund`. A compensation claim, a lost-property report and an EasyRide check-in need the person's approval of exactly that call too, without a quote.

Each of these operations currently stops at `NeedsAnotherRoute`, even with a signed-in session. No approval is spent.

## Permissions

Open to agents: `sbb::tickets::present` (it always refuses) and the describe lines (`…::describe`, which only say what a call would do). Every other function reads the person's account (tickets, travelcards, profile, companions, payment methods, saved journeys, travels, and offers priced with their travelcards) or acts in their name (buy, refund, parking, compensation, lost property, EasyRide check-in and check-out), and needs approval. Denied: `sbb::on-config-change` (the configuration worker runs it) and the three events (only the worker raises them).

## Observability

One wide event per call, with the function and whether it was refused. The answers hold the person's tickets, travels and payments, so the worker sets `III_DISABLE_TRACE_PAYLOADS=1` and keeps inputs and outputs out of the engine's traces.
