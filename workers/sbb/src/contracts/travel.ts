/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Travelling: EasyRide, parking at a station, compensation for a late train, and lost property.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
  QuoteRefused,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { NeedsAnotherRoute } from "./errors.ts";
import {
  account,
  Day,
  Iso,
  Money,
  optional,
  needs,
  PHONE,
  WEB,
} from "./shared.ts";

export const EasyRideTrip = Schema.Struct({
  checked_in: Iso,
  checked_out: Schema.NullOr(Iso),
  from: Schema.String,
  to: Schema.NullOr(Schema.String),
  price: Schema.NullOr(Money).annotate({
    description: "Null until SBB has priced it, usually the next day.",
  }),
  state: Schema.Literals(["travelling", "pricing", "billed"]),
});

export const easyRideTrips = defineFunction({
  title: "List EasyRide trips (not offered)",
  ...needs({
    capability: "EasyRide trips and what each cost",
    does: "The person's EasyRide trips: where they checked in and out, and what each cost once SBB has billed it.",
    id: "sbb::easyride::trips",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({ account, from: optional(Day), to: optional(Day) }),
  output: Schema.Struct({ trips: Schema.Array(EasyRideTrip) }),
});

export const easyRideStatus = defineFunction({
  title: "Check EasyRide (not offered)",
  ...needs({
    capability: "whether the person is checked in with EasyRide",
    does: "Whether the person is checked in with EasyRide right now, and since where.",
    id: "sbb::easyride::status",
    reads: true,
    route: PHONE,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({ account }),
  output: Schema.Struct({ trip: Schema.NullOr(EasyRideTrip) }),
});

export const easyRideCheckIn = defineFunction({
  title: "Check in with EasyRide (not offered)",
  ...needs({
    capability: "checking in with EasyRide",
    does: "Checks the person in with EasyRide, starting a trip that SBB bills afterwards. EasyRide tracks the trip from the phone's location and motion, so only the app on the phone they carry can do it; a server cannot check anyone in. It spends money, so it runs only after the person approved exactly this call (NeedsPersonApproval otherwise).",
    id: "sbb::easyride::check-in",
    reads: false,
    route: PHONE,
  }),
  approvalDescribe: describeId({ id: "sbb::easyride::check-in" }),
  onBehalf: "spends",
  error: Schema.Union([NeedsAnotherRoute, NeedsPersonApproval]),
  input: takesOnly(Schema.Struct({ account })),
  output: Schema.Struct({ trip: EasyRideTrip }),
  refuses:
    "Nothing serves this route yet: it needs the SBB app on the person's phone",
});

export const easyRideCheckOut = defineFunction({
  title: "Check out with EasyRide (not offered)",
  ...needs({
    capability: "checking out of EasyRide",
    does: "Checks the person out of EasyRide where they are, ending the trip so SBB can price it. Only the app on their phone can do it.",
    id: "sbb::easyride::check-out",
    reads: false,
    route: PHONE,
  }),
  error: NeedsAnotherRoute,
  input: takesOnly(Schema.Struct({ account })),
  output: Schema.Struct({ trip: EasyRideTrip }),
  onBehalf: "nobody_else",
  refuses:
    "Nothing serves this route yet: it needs the SBB app on the person's phone",
});

/** Everything a parking purchase commits to. A person approves exactly this. */
export const ParkingQuote = Schema.Struct({
  quote: Schema.String.annotate({
    description: "From sbb::parking::quote; good for one purchase.",
  }),
  station: Schema.String,
  from: Day,
  to: Day,
  plate: Schema.String.annotate({ description: "The car's number plate." }),
  total: Money.annotate({ description: "What will be charged." }),
});
export type ParkingQuote = typeof ParkingQuote.Type;

export const quoteParking = defineFunction({
  title: "Price parking (not offered)",
  ...needs({
    capability: "quoting parking at a station (P+Rail)",
    does: "Prices P+Rail parking at a station for a day or a month and returns a quote: the station, the period, the plate and the price. Changes nothing at SBB; pass the quote to sbb::parking::buy.",
    id: "sbb::parking::quote",
    reads: true,
    route: WEB,
  }),
  error: NeedsAnotherRoute,
  input: Schema.Struct({
    account,
    station: Schema.String,
    from: Day,
    to: Day,
    plate: Schema.String,
  }),
  output: Schema.Struct({
    ...ParkingQuote.fields,
    expires: Schema.String.annotate({
      description: "ISO 8601; the quote cannot be bought after.",
    }),
  }),
});

export const buyParking = defineFunction({
  title: "Pay for parking (not offered)",
  ...needs({
    capability: "buying parking at a station (P+Rail)",
    does: "Buys the parking a quote describes. It spends money, so it buys only after the person approved exactly this call in approval-gate (NeedsPersonApproval otherwise), and only the quote offered for it, unused, unexpired and unchanged (QuoteRefused otherwise).",
    id: "sbb::parking::buy",
    reads: false,
    route: WEB,
  }),
  approvalDescribe: describeId({ id: "sbb::parking::buy" }),
  onBehalf: "spends",
  error: Schema.Union([NeedsAnotherRoute, NeedsPersonApproval, QuoteRefused]),
  input: takesOnly(Schema.Struct({ account, ...ParkingQuote.fields })),
  output: Schema.Struct({ id: Schema.String, total: Money }),
  refuses: "This web operation is unavailable even after SBB sign-in",
});

export const claimCompensation = defineFunction({
  title: "Claim money for a delay (not offered)",
  ...needs({
    capability: "claiming compensation for a late train",
    does: "Claims SBB's compensation for a journey that arrived an hour or more late, for a ticket bought on the account. It sends a claim in the person's name, so it runs only after the person approved exactly this call (NeedsPersonApproval otherwise).",
    id: "sbb::compensation::claim",
    reads: false,
    route: WEB,
  }),
  approvalDescribe: describeId({ id: "sbb::compensation::claim" }),
  onBehalf: "sends",
  error: Schema.Union([NeedsAnotherRoute, NeedsPersonApproval]),
  input: takesOnly(
    Schema.Struct({
      account,
      ticket: Schema.String.annotate({
        description: "A ticket id from sbb::tickets::list.",
      }),
    })
  ),
  output: Schema.Struct({ claim: Schema.String, amount: Schema.NullOr(Money) }),
  refuses: "This web operation is unavailable even after SBB sign-in",
});

export const reportLostProperty = defineFunction({
  title: "Report something lost (not offered)",
  ...needs({
    capability: "reporting something lost on a train",
    does: "Reports an item lost on a train or at a station to SBB's lost property service, with where and when. It sends a report in the person's name, so it runs only after the person approved exactly this call (NeedsPersonApproval otherwise).",
    id: "sbb::lost-property::report",
    reads: false,
    route: WEB,
  }),
  approvalDescribe: describeId({ id: "sbb::lost-property::report" }),
  onBehalf: "sends",
  error: Schema.Union([NeedsAnotherRoute, NeedsPersonApproval]),
  input: takesOnly(
    Schema.Struct({
      account,
      item: Schema.String.annotate({
        description: "What it is and what it looks like.",
      }),
      where: Schema.String.annotate({ description: "The train or station." }),
      when: Iso,
    })
  ),
  output: Schema.Struct({ report: Schema.String }),
  refuses: "This web operation is unavailable even after SBB sign-in",
});

/** What the person approving a parking purchase reads; approval-gate calls it. Changes nothing. */
export const describeParking = describeContract(buyParking);
/** What the person approving a compensation claim reads. */
export const describeClaim = describeContract(claimCompensation);
/** What the person approving a lost-property report reads. */
export const describeLostProperty = describeContract(reportLostProperty);
/** What the person approving an EasyRide check-in reads. */
export const describeCheckIn = describeContract(easyRideCheckIn);
