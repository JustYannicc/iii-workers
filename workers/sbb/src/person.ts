// The person's own details, the people they travel with, their travelcards and how they pay.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { ask, Id, language } from "./ask.ts";
import {
  getProfile,
  listPaymentMethods,
  listTravelcards,
  listTravellers,
} from "./contracts.ts";
import type { Travelcard } from "./contracts.ts";
import { classOf, joined, nameOf, Named, Period } from "./wire.ts";

const Text = Schema.NullOr(Schema.String);

const Profile = Schema.Struct({
  user: Schema.Struct({
    ...Named.fields,
    ckmNumber: Text,
    communicationLanguage: Text,
    userAddress: Schema.NullOr(
      Schema.Struct({
        additionalAddressLine: Text,
        city: Text,
        coField: Text,
        country: Text,
        poBox: Text,
        postalCode: Text,
        street: Text,
      })
    ),
  }),
});

const orNull = (text: string) => (text === "" ? null : text);

const addressOf = (address: typeof Profile.Type.user.userAddress) =>
  address === null
    ? null
    : orNull(
        joined(
          [
            address.coField,
            address.additionalAddressLine,
            address.street,
            address.poBox,
            joined([address.postalCode, address.city], " "),
            address.country,
          ],
          ", "
        )
      );

export const getProfileLive = implement(getProfile, ({ account }) =>
  ask("Profile", Profile, account).pipe(
    Effect.map(({ user }) => ({
      address: addressOf(user.userAddress),
      customer_number: user.ckmNumber,
      language: user.communicationLanguage,
      name: orNull(nameOf(user)),
    }))
  )
);

/** The person's own role at SBB, which it wants beside the token for what belongs to them. */
const roleOf = (account: string | undefined) =>
  ask(
    "Role",
    Schema.Struct({ user: Schema.Struct({ roleId: Id }) }),
    account
  ).pipe(Effect.map(({ user }) => user.roleId));

const Companions = Schema.Struct({
  coTravellers: Schema.Array(
    Schema.Struct({
      ...Named.fields,
      discountCards: Schema.Array(Schema.Struct({ productCode: Text })),
    })
  ),
});

export const listTravellersLive = implement(listTravellers, ({ account }) =>
  Effect.gen(function* travellers() {
    const { coTravellers } = yield* ask("Companions", Companions, account, {
      userRoleId: yield* roleOf(account),
    });
    return {
      travellers: coTravellers.map((one) => ({
        name: orNull(nameOf(one)),
        travelcards: one.discountCards.flatMap(({ productCode }) =>
          productCode === null ? [] : [productCode]
        ),
      })),
    };
  })
);

const card = { description: Schema.String, validity: Schema.NullOr(Period) };

const Travelcards = Schema.Struct({
  travelcardsSummary: Schema.Array(
    Schema.Union([
      Schema.Struct({
        ...card,
        __typename: Schema.Literal("HtaPlusCardSummary"),
        status: Text,
        terminationDate: Period.fields.to,
      }),
      Schema.Struct({
        ...card,
        __typename: Schema.Literal("FvpCardSummary"),
        ticketClass: Text,
      }),
      Schema.Struct({
        ...card,
        __typename: Schema.Literal("RenewalBasedCardSummary"),
        activationDetails: Schema.NullOr(Schema.Struct({ link: Text })),
        route: Schema.NullOr(
          Schema.Struct({ departure: Text, destination: Text })
        ),
        travelClass: Text,
        zones: Schema.NullOr(
          Schema.Array(
            Schema.Struct({
              ids: Schema.Array(Schema.String),
              info: Text,
              name: Text,
            })
          )
        ),
      }),
      Schema.Struct({
        ...card,
        __typename: Schema.Literal("ContractBasedCardSummary"),
      }),
    ])
  ),
});
type WireCard = (typeof Travelcards.Type.travelcardsSummary)[number];

const KINDS = {
  ContractBasedCardSummary: "contract",
  FvpCardSummary: "staff",
  HtaPlusCardSummary: "half_fare_plus",
  RenewalBasedCardSummary: "renewal",
} as const;

type HalfFarePlus = Extract<
  WireCard,
  { readonly __typename: "HtaPlusCardSummary" }
>;

const HALF_FARE_PLUS_STATES = new Map<
  string | null,
  NonNullable<typeof Travelcard.Type.state>
>([
  ["PAID_ACTIVE", "active"],
  ["PAID_INACTIVE", "not_activated"],
  ["PAYMENT_PENDING_ACTIVE", "payment_pending"],
  ["PAYMENT_PENDING_INACTIVE", "payment_pending"],
  ["UNPAID_ACTIVE", "unpaid"],
  ["UNPAID_INACTIVE", "unpaid"],
]);

const isCancelled = ({ status, terminationDate }: HalfFarePlus) =>
  terminationDate !== null || (status?.startsWith("TERMINATED") ?? false);

/** Beside the dates: how a Half Fare PLUS stands, and whether a renewal is still to be activated. */
const stateOf = (wire: WireCard): typeof Travelcard.Type.state => {
  if (wire.__typename === "HtaPlusCardSummary") {
    return isCancelled(wire)
      ? "cancelled"
      : (HALF_FARE_PLUS_STATES.get(wire.status) ?? null);
  }
  return wire.__typename === "RenewalBasedCardSummary" &&
    wire.activationDetails !== null
    ? "not_activated"
    : null;
};

/** A cancelled card ends the day it was cancelled to, not on the date it once had. */
const endOf = (wire: WireCard) =>
  wire.__typename === "HtaPlusCardSummary" && isCancelled(wire)
    ? wire.terminationDate
    : (wire.validity?.to ?? null);

/** What SBB says of one kind of card alone, null or empty for the others. */
const ownOf = (wire: WireCard) => {
  const none = { class: null, from: null, to: null, zones: [] };
  if (wire.__typename === "FvpCardSummary") {
    return { ...none, class: classOf(wire.ticketClass) };
  }
  return wire.__typename === "RenewalBasedCardSummary"
    ? {
        class: classOf(wire.travelClass),
        from: wire.route?.departure ?? null,
        to: wire.route?.destination ?? null,
        // As the site's page words a zone: its network with the zones' numbers, else its name.
        zones: (wire.zones ?? [])
          .map(({ ids, info, name }) =>
            joined([info], "") === ""
              ? joined([name], "")
              : joined([info, ids.join(", ")], " ")
          )
          .filter((zone) => zone !== ""),
      }
    : none;
};

const toTravelcard = (wire: WireCard): typeof Travelcard.Type => ({
  ...ownOf(wire),
  kind: KINDS[wire.__typename],
  product: wire.description,
  state: stateOf(wire),
  valid_from: wire.validity?.from ?? null,
  valid_until: endOf(wire),
});

export const listTravelcardsLive = implement(listTravelcards, ({ account }) =>
  Effect.gen(function* travelcards() {
    const { travelcardsSummary } = yield* ask(
      "Travelcards",
      Travelcards,
      account,
      { language: yield* language }
    );
    return { travelcards: travelcardsSummary.map(toTravelcard) };
  })
);

const method = {
  defaultPaymentCard: Schema.Boolean,
  description: Text,
  expirationMonth: Schema.NullOr(Schema.Int),
  expirationYear: Schema.NullOr(Schema.Int),
  maskedPaymentCard: Text,
  paymentMethod: Schema.String,
};

const PaymentMethods = Schema.Struct({
  paymentData: Schema.Struct({
    htaStatus: Schema.NullOr(Schema.Array(Schema.Struct({ contractId: Text }))),
    paymentCards: Schema.Array(Schema.Struct({ ...method, contractId: Text })),
    vouchers: Schema.Array(Schema.Struct(method)),
  }),
});

/** Half Fare PLUS, whose credit pays only while its contract runs. */
const HALF_FARE_PLUS = "PLU";

/** The last digits a mask such as 490000xxxxxx0094 shows, four at most. */
const lastDigits = (mask: string | null) =>
  /\d{1,4}$/u.exec(mask?.trim() ?? "")?.[0];

/** The month a card runs out; SBB's page shows a year of two digits as well as one of four. */
const expiryOf = ({
  expirationMonth: month,
  expirationYear: year,
}: Schema.Struct.Type<typeof method>) =>
  month === null || year === null || month === 0 || year === 0
    ? null
    : `${year < 100 ? 2000 + year : year}-${String(month).padStart(2, "0")}`;

const toMethod = (
  kind: "card" | "voucher",
  wire: Schema.Struct.Type<typeof method>
) => {
  const digits = lastDigits(wire.maskedPaymentCard);
  return {
    code: wire.paymentMethod,
    default: wire.defaultPaymentCard,
    expires: expiryOf(wire),
    kind,
    label: joined(
      [
        wire.description ?? wire.paymentMethod,
        digits === undefined ? null : `•••• ${digits}`,
      ],
      " "
    ),
  };
};

export const listPaymentMethodsLive = implement(
  listPaymentMethods,
  ({ account }) =>
    Effect.gen(function* paymentMethods() {
      const { paymentData } = yield* ask(
        "PaymentMethods",
        PaymentMethods,
        account,
        { language: yield* language, userRoleId: yield* roleOf(account) }
      );
      // As the site's page: a Half Fare PLUS that ran out is no way to pay any more.
      const running = new Set(
        (paymentData.htaStatus ?? []).map(({ contractId }) => contractId)
      );
      const usable = paymentData.paymentCards.filter(
        ({ contractId, paymentMethod }) =>
          paymentMethod !== HALF_FARE_PLUS || running.has(contractId)
      );
      return {
        methods: [
          ...usable.map((one) => toMethod("card", one)),
          ...paymentData.vouchers.map((one) => toMethod("voucher", one)),
        ],
      };
    })
);
