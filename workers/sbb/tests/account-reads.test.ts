// The account's reads, through web-sessions itself, against stand-ins of SBB's site, its token
// address and its API. The answers are shaped after the documents the site's own pages send:
// nobody has seen a signed-in one yet.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Effect, Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";
import { listAccounts } from "web-sessions/contracts";
import { withWebSessions } from "web-sessions/testing";
import type { Answer } from "web-sessions/testing";

import {
  getProfile,
  listPaymentMethods,
  listTickets,
  listTravelcards,
  listTravellers,
  NeedsPerson,
  NoDocument,
  SbbRefused,
  ticketDocument,
  UnexpectedAnswer,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { QUERIES } from "../src/queries.ts";
import { API, site } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const TOKEN = "e30.stand-in-of-the-swisspass-token.sig";
const LOGIN = "https://login.sbb.ch/access-token";
type Asked = keyof typeof QUERIES;

const period = { from: "2026-12-01", to: "2027-11-30" };
const order = {
  __typename: "OrderSummary",
  activationDetails: null,
  description: "Point-to-point ticket",
  externalId: "6d1f2b1e-0000-4000-8000-000000000001",
  fullyRefundedItemCount: 0,
  partiallyRefundedItemCount: 0,
  passengers: [
    { firstName: "Ada", lastName: "Muster" },
    { firstName: null, lastName: null },
  ],
  price: { amount: 38.5, currency: "CHF" },
  purchaseDate: "2026-12-10T18:04:11.123Z",
  route: { departure: "Bern", destination: "Lausanne", via: ["Fribourg"] },
  totalItemCount: 2,
  validity: {
    from: "2026-12-11T00:00:00+01:00",
    to: "2026-12-12T05:00:00+01:00",
  },
  validityTag: "FUTURE",
};
const subscription = {
  __typename: "ContractSubscriptionOrder",
  description: "GA Travelcard",
  id: "contract-1",
  status: "ACTIVE",
  ticketClass: "SECOND",
  validity: { from: "2026-01-01", to: null },
  validityTag: "CURRENT",
};
const visa = {
  contractId: null,
  defaultPaymentCard: true,
  description: "Visa",
  expirationMonth: 6,
  expirationYear: 28,
  maskedPaymentCard: "490000xxxxxx0094",
  paymentMethod: "VIS",
};
const plus = {
  ...visa,
  contractId: "plus-1",
  defaultPaymentCard: false,
  description: "Half Fare PLUS",
  expirationMonth: null,
  expirationYear: null,
  maskedPaymentCard: null,
  paymentMethod: "PLU",
};
const pdf = (id: string | null, refundStatus: string | null = null) => ({
  documents: { pdfTicket: { id } },
  refundStatus,
});

/** What SBB answers each question with, under `data`. */
const usual = {
  Companions: {
    coTravellers: [
      {
        discountCards: [{ productCode: "GA2KL" }, { productCode: null }],
        firstName: "Bo",
        lastName: "Muster",
      },
    ],
  },
  Documents: {
    orderReceiptDocuments: [
      {
        __typename: "PrintableReceipt",
        mimeType: "PDF",
        printData: "JVBERi0xLjQ=",
      },
    ],
  },
  OrderDocuments: {
    orderDetail: {
      abos: [
        {
          documents: {
            receipts: [
              { id: "receipt-1", type: "KAUF_BELEG" },
              { id: "receipt-2", type: "UEBERGANG_BELEG" },
            ],
          },
        },
      ],
      activationDetails: null,
      groupReservations: null,
      reservations: [pdf("pdf-1"), pdf("pdf-2")],
      tickets: [
        pdf("pdf-1"),
        pdf(null),
        { documents: null, refundStatus: null },
      ],
    },
  },
  Orders: { ordersAndSubscriptionsSummary: [order, subscription] },
  PaymentMethods: {
    paymentData: {
      htaStatus: [{ contractId: "plus-1" }],
      paymentCards: [visa, plus, { ...plus, contractId: "plus-0" }],
      vouchers: [
        {
          defaultPaymentCard: false,
          description: null,
          expirationMonth: 1,
          expirationYear: 2027,
          maskedPaymentCard: null,
          paymentMethod: "GUT",
        },
      ],
    },
  },
  Profile: {
    user: {
      ckmNumber: "123-456-789-0",
      communicationLanguage: "DE",
      firstName: "Ada",
      lastName: "Muster",
      userAddress: {
        additionalAddressLine: null,
        city: "Bern",
        coField: "",
        country: "CH",
        poBox: null,
        postalCode: "3000",
        street: "Musterweg 1",
      },
    },
  },
  Role: { user: { roleId: "b7e1c9d2-0000-4000-8000-00000000000a" } },
  Travelcards: {
    travelcardsSummary: [
      {
        __typename: "HtaPlusCardSummary",
        description: "Half Fare PLUS",
        status: "PAID_ACTIVE",
        terminationDate: null,
        validity: { from: null, to: null },
      },
      {
        __typename: "FvpCardSummary",
        description: "FVP",
        ticketClass: "FIRST",
        validity: period,
      },
      {
        __typename: "RenewalBasedCardSummary",
        activationDetails: null,
        description: "Regional pass",
        route: { departure: "Bern", destination: "Thun" },
        travelClass: "SECOND_CLASS",
        validity: period,
        zones: [
          { ids: ["110", "121"], info: "ZVV", name: "Zürich" },
          { ids: [], info: null, name: "Libero" },
        ],
      },
      {
        __typename: "ContractBasedCardSummary",
        description: "Half Fare",
        validity: null,
      },
    ],
  },
} satisfies Record<Asked, Schema.Json>;

/** The header of the site's page, for a visitor and for a person who is signed in. */
const header = ({ account }: { readonly account: string | undefined }) =>
  account === undefined
    ? '<sbb-header-button data-testid="login">Sign in</sbb-header-button>'
    : '<sbb-header-button id="user-menu-trigger">Member</sbb-header-button>';

const isAsked = Schema.is(
  Schema.Literals([
    "Companions",
    "Documents",
    "OrderDocuments",
    "Orders",
    "PaymentMethods",
    "Profile",
    "Role",
    "Travelcards",
  ])
);
/** Which of the worker's documents a call sent: any other is not the worker's. */
const nameOf = (query: string): Asked => {
  const [name] =
    Object.entries(QUERIES).find(([, document]) => document === query) ?? [];
  assert.ok(isAsked(name), `not a document of the worker: ${query}`);
  return name;
};

const Sent = Schema.Struct({
  query: Schema.String,
  variables: Schema.Record(Schema.String, Schema.Json),
});

/** SBB with these answers in place of the usual ones, `whole` ones as they are. */
const sbb = async (
  answers: Partial<Record<Asked, Schema.Json>> = {},
  whole: Partial<Record<Asked, Answer>> = {},
  language: "de" | "en" = "en"
) => {
  const asked: { name: Asked; variables: Schema.JsonObject }[] = [];
  const h = await withWebSessions(
    site,
    {
      "/": "",
      "/en": header,
      [`POST ${API}/`]: ({ json }) => {
        const { query, variables } = Schema.decodeUnknownSync(Sent)(json);
        const name = nameOf(query);
        assert.equal(variables.swisspassToken, TOKEN);
        asked.push({ name, variables });
        return whole[name] ?? { json: { data: answers[name] ?? usual[name] } };
      },
      [LOGIN]: ({ account }) =>
        account === undefined
          ? { status: 204 }
          : { json: { accessToken: TOKEN, expiresIn: 300 } },
    },
    {
      functions: serve(...functions).pipe(
        Layer.provide(settings.of({ language, quote_minutes: 10 }))
      ),
    }
  );
  return { ...h, asked };
};
type Sbb = Awaited<ReturnType<typeof sbb>>;

const answered = async <A, E>(
  h: Sbb,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const result = await h.run(effect);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};
const failed = async <A, E>(h: Sbb, effect: Effect.Effect<A, E, IIIWorker>) => {
  const result = await h.run(effect);
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  return result.failure;
};

test("tickets come with journey, validity, price and state, a subscription with what SBB says of it", async ({
  onTestFinished,
}) => {
  const h = await sbb();
  onTestFinished(h.close);
  const { tickets } = await answered(h, call(listTickets, {}));
  assert.deepEqual(tickets, [
    {
      bought: "2026-12-10T18:04:11.123Z",
      class: null,
      contract_status: null,
      from: "Bern",
      id: order.externalId,
      kind: "order",
      price: { amount: 38.5, currency: "CHF" },
      product: "Point-to-point ticket",
      refunded: "none",
      state: "upcoming",
      to: "Lausanne",
      travel_days: null,
      travellers: ["Ada Muster"],
      unnamed_passengers: 1,
      valid_from: "2026-12-11T00:00:00+01:00",
      valid_until: "2026-12-12T05:00:00+01:00",
      via: ["Fribourg"],
    },
    {
      bought: null,
      class: "second",
      contract_status: "ACTIVE",
      from: null,
      id: "contract-1",
      kind: "subscription",
      price: null,
      product: "GA Travelcard",
      refunded: null,
      state: "valid",
      to: null,
      travel_days: null,
      travellers: [],
      valid_from: "2026-01-01",
      valid_until: null,
      via: [],
    },
  ]);
});

for (const [what, given, state] of [
  ["blocked, whatever its dates say", { status: "LOCKED" }, "blocked"],
  ["not active", { status: "INACTIVE" }, null],
  ["of no standing", { status: null }, null],
  [
    "cancelled before it began",
    { status: "CANCELLED", validityTag: "FUTURE" },
    null,
  ],
  ["active and to come", { validityTag: "FUTURE" }, "upcoming"],
  [
    "cancelled and over",
    { status: "CANCELLED", validityTag: "EXPIRED" },
    "expired",
  ],
] as const) {
  test(`a travelcard whose contract is ${what} is ${state}`, async ({
    onTestFinished,
  }) => {
    const h = await sbb({
      Orders: {
        ordersAndSubscriptionsSummary: [
          { ...subscription, ticketClass: "THIRD", ...given },
        ],
      },
    });
    onTestFinished(h.close);
    const { tickets } = await answered(h, call(listTickets, {}));
    assert.equal(tickets[0]?.state, state);
    assert.equal(
      tickets[0].contract_status,
      "status" in given ? given.status : "ACTIVE"
    );
    // A class this worker does not know is none, not a wrong one.
    assert.equal(tickets[0].class, null);
  });
}

test("a ticket whose travel days are to be activated is not called valid, and its PDF is a receipt", async ({
  onTestFinished,
}) => {
  const h = await sbb({
    OrderDocuments: {
      orderDetail: {
        ...usual.OrderDocuments.orderDetail,
        abos: null,
        activationDetails: { totalCount: 6 },
      },
    },
    Orders: {
      ordersAndSubscriptionsSummary: [
        {
          ...order,
          activationDetails: { remainingCount: 4, totalCount: 6 },
          validityTag: "CURRENT",
        },
        {
          ...order,
          activationDetails: { remainingCount: 3, totalCount: null },
          validityTag: "CURRENT",
        },
      ],
    },
  });
  onTestFinished(h.close);
  const { tickets } = await answered(h, call(listTickets, {}));
  assert.deepEqual(
    tickets.map(({ state, travel_days: days }) => [state, days]),
    [
      [null, { left: 4, total: 6 }],
      [null, { left: 3, total: null }],
    ]
  );
  const failure = await failed(h, call(ticketDocument, { id: "o-1" }));
  assert.ok(failure instanceof NoDocument, String(failure));
  assert.equal(failure.why, "activate_first");
  await answered(h, call(ticketDocument, { id: "o-1", kind: "receipt" }));
  assert.deepEqual(h.asked.at(-1)?.variables.referencedIds, ["pdf-1", "pdf-2"]);
});

for (const [what, items, days, given, why] of [
  [
    "every ticket was refunded",
    [pdf("a", "TOTAL_REFUND")],
    null,
    [],
    "refunded",
  ],
  [
    "one of two was refunded",
    [pdf("a", "TOTAL_REFUND"), pdf("b")],
    null,
    ["b"],
    undefined,
  ],
  [
    "one was refunded in part",
    [pdf("a", "PARTIAL_REFUND")],
    null,
    [],
    "refunded",
  ],
  [
    "its days were to be activated and it was refunded",
    [pdf("a", "TOTAL_REFUND")],
    { totalCount: 6 },
    [],
    "refunded",
  ],
  [
    "SBB does not say how many days are to be activated",
    [pdf("a")],
    { totalCount: null },
    ["a"],
    undefined,
  ],
  [
    "its days are to be activated and it has no PDF",
    [pdf(null)],
    { totalCount: 6 },
    [],
    "none_offered",
  ],
] as const) {
  test(`where ${what}, only a ticket that is still one is given`, async ({
    onTestFinished,
  }) => {
    const h = await sbb({
      OrderDocuments: {
        orderDetail: {
          abos: null,
          activationDetails: days,
          groupReservations: null,
          reservations: null,
          tickets: items,
        },
      },
    });
    onTestFinished(h.close);
    const result = await h.run(call(ticketDocument, { id: "o-1" }));
    assert.equal(
      result._tag === "Failure" && result.failure instanceof NoDocument
        ? result.failure.why
        : undefined,
      why
    );
    assert.deepEqual(
      h.asked
        .filter(({ name }) => name === "Documents")
        .flatMap(({ variables }) => variables.referencedIds),
      given
    );
  });
}

for (const [whole, part, all, refunded] of [
  [2, 0, 2, "all"],
  [1, 0, 2, "part"],
  [0, 1, 1, "part"],
  [0, 0, 0, null],
  [null, 0, 2, null],
] as const) {
  test(`${whole} items refunded and ${part} in part of ${all} is ${refunded}`, async ({
    onTestFinished,
  }) => {
    const h = await sbb({
      Orders: {
        ordersAndSubscriptionsSummary: [
          {
            ...order,
            fullyRefundedItemCount: whole,
            partiallyRefundedItemCount: part,
            totalItemCount: all,
          },
        ],
      },
    });
    onTestFinished(h.close);
    const { tickets } = await answered(h, call(listTickets, {}));
    assert.equal(tickets[0]?.refunded, refunded);
    // Refunded whole it is not valid any more, though its dates say so.
    assert.equal(
      tickets[0].state,
      refunded === "all" ? "cancelled" : "upcoming"
    );
  });
}

test("the days asked for are whole Swiss days, a year back and 90 days ahead when none is given", async ({
  onTestFinished,
}) => {
  const h = await sbb({}, {}, "de");
  onTestFinished(h.close);
  await answered(
    h,
    call(listTickets, { from: "2026-03-29", to: "2026-07-01" })
  );
  assert.deepEqual(h.asked[0]?.variables, {
    filter: {
      from: "2026-03-28T23:00:00.000Z",
      sortBy: "TRAVEL_TIME",
      to: "2026-07-01T21:59:59.999Z",
    },
    language: "DE",
    swisspassToken: TOKEN,
  });
  const listed = await answered(h, call(listTickets, {}));
  const { filter } = Schema.decodeUnknownSync(
    Schema.Struct({
      filter: Schema.Struct({ from: Schema.String, to: Schema.String }),
    })
  )(h.asked[1]?.variables);
  assert.deepEqual(listed.searched_period, filter);
  const days = (Date.parse(filter.to) - Date.parse(filter.from)) / 86_400_000;
  // 365 or 366 days back, today, and 90 ahead; an hour either way where the clocks changed.
  assert.ok(days > 455.9 && days < 457.1, String(days));
});

for (const [given, from, to] of [
  [
    { to: "2020-07-01" },
    "2019-06-30T22:00:00.000Z",
    "2020-07-01T21:59:59.999Z",
  ],
  [
    { from: "2099-01-01" },
    "2098-12-31T23:00:00.000Z",
    "2099-04-01T21:59:59.999Z",
  ],
] as const) {
  test(`${JSON.stringify(given)} alone asks for a period around that day`, async ({
    onTestFinished,
  }) => {
    const h = await sbb();
    onTestFinished(h.close);
    await answered(h, call(listTickets, given));
    assert.partialDeepStrictEqual(h.asked[0]?.variables, {
      filter: { from, to },
    });
  });
}

for (const input of [
  { from: "2026-02-30" },
  { to: "2026-13-01" },
  { from: "2026-07-02", to: "2026-07-01" },
]) {
  test(`${JSON.stringify(input)} is refused before SBB is asked`, async ({
    onTestFinished,
  }) => {
    const h = await sbb();
    onTestFinished(h.close);
    await failed(h, call(listTickets, input));
    assert.deepEqual(h.seen, []);
  });
}

test("a ticket's PDF is the files of the order's tickets and reservations, each asked for once", async ({
  onTestFinished,
}) => {
  const h = await sbb();
  onTestFinished(h.close);
  const id = order.externalId;
  assert.deepEqual(await answered(h, call(ticketDocument, { id })), {
    documents: [{ base64: "JVBERi0xLjQ=", content_type: "application/pdf" }],
  });
  await answered(h, call(ticketDocument, { id, kind: "receipt" }));
  const each = { language: "EN", swisspassToken: TOKEN };
  const order1 = { variables: { ...each, externalId: id } };
  assert.deepEqual(h.asked, [
    { name: "OrderDocuments", ...order1 },
    {
      name: "Documents",
      variables: { ...each, referencedIds: ["pdf-1", "pdf-2"] },
    },
    { name: "OrderDocuments", ...order1 },
    {
      name: "Documents",
      variables: { ...each, referencedIds: ["receipt-1"] },
    },
  ]);
});

test("an order SBB does not know and one without a document are told apart", async ({
  onTestFinished,
}) => {
  const unknown = await sbb({ OrderDocuments: { orderDetail: null } });
  onTestFinished(unknown.close);
  const none = {
    activationDetails: null,
    groupReservations: [],
    reservations: [],
    tickets: [],
  };
  const bare = await sbb({
    OrderDocuments: { orderDetail: { ...none, abos: [] } },
  });
  onTestFinished(bare.close);
  for (const [h, why] of [
    [unknown, "unknown_order"],
    [bare, "none_offered"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one stand-in after the other
    const failure = await failed(h, call(ticketDocument, { id: "o-1" }));
    assert.ok(failure instanceof NoDocument, String(failure));
    assert.equal(failure.why, why);
    assert.deepEqual(
      h.asked.map(({ name }) => name),
      ["OrderDocuments"]
    );
  }
});

test("travelcards of every kind, each with what SBB says of it", async ({
  onTestFinished,
}) => {
  const h = await sbb();
  onTestFinished(h.close);
  const { travelcards } = await answered(h, call(listTravelcards, {}));
  const none = { class: null, from: null, state: null, to: null, zones: [] };
  const valid = { valid_from: "2026-12-01", valid_until: "2027-11-30" };
  const open = { valid_from: null, valid_until: null };
  assert.deepEqual(travelcards, [
    {
      ...none,
      ...open,
      kind: "half_fare_plus",
      product: "Half Fare PLUS",
      state: "active",
    },
    { ...none, ...valid, class: "first", kind: "staff", product: "FVP" },
    {
      ...valid,
      class: "second",
      from: "Bern",
      kind: "renewal",
      product: "Regional pass",
      state: null,
      to: "Thun",
      zones: ["ZVV 110, 121", "Libero"],
    },
    { ...none, ...open, kind: "contract", product: "Half Fare" },
  ]);
});

for (const [status, terminationDate, state, until] of [
  ["TERMINATED", "2026-11-30", "cancelled", "2026-11-30"],
  ["PAID_ACTIVE", "2026-11-30", "cancelled", "2026-11-30"],
  ["TERMINATED_INACTIVE", null, "cancelled", null],
  ["UNPAID_ACTIVE", null, "unpaid", period.to],
  ["PAYMENT_PENDING_INACTIVE", null, "payment_pending", period.to],
  ["PAID_INACTIVE", null, "not_activated", period.to],
  ["SOMETHING_NEW", null, null, period.to],
] as const) {
  test(`a Half Fare PLUS that is ${status}, ended ${terminationDate}, is ${state} until ${until}`, async ({
    onTestFinished,
  }) => {
    const h = await sbb({
      Travelcards: {
        travelcardsSummary: [
          {
            __typename: "HtaPlusCardSummary",
            description: "Half Fare PLUS",
            status,
            terminationDate,
            validity: period,
          },
        ],
      },
    });
    onTestFinished(h.close);
    const { travelcards } = await answered(h, call(listTravelcards, {}));
    assert.equal(travelcards[0]?.state, state);
    assert.equal(travelcards[0].valid_until, until);
  });
}

test("a pass that is still to be activated says so", async ({
  onTestFinished,
}) => {
  const pass = usual.Travelcards.travelcardsSummary.find(
    (card) => card.__typename === "RenewalBasedCardSummary"
  );
  assert.ok(pass !== undefined);
  const h = await sbb({
    Travelcards: {
      travelcardsSummary: [
        { ...pass, activationDetails: { link: "https://example.com/a" } },
      ],
    },
  });
  onTestFinished(h.close);
  const { travelcards } = await answered(h, call(listTravelcards, {}));
  assert.equal(travelcards[0]?.state, "not_activated");
});

test("an id web-sessions blanked is never sent back to SBB", async ({
  onTestFinished,
}) => {
  const h = await sbb({ Role: { user: { roleId: "[withheld]" } } });
  onTestFinished(h.close);
  const failure = await failed(h, call(listTravellers, {}));
  assert.ok(failure instanceof UnexpectedAnswer, String(failure));
  assert.deepEqual(
    h.asked.map(({ name }) => name),
    ["Role"]
  );
});

test("SBB's API is called from its own page alone", () => {
  assert.equal(site.site.transport, "page");
  assert.equal(site.site.signed_out_may_pass, true);
});

for (const [what, answer, tag] of [
  ["a 401 from its API", { json: {}, status: 401 }, "SiteUnavailable"],
  [
    "a page from its API",
    { html: "<h1>Later</h1>", status: 503 },
    "SiteUnavailable",
  ],
] as const) {
  test(`${what} is SBB's trouble, and the account stays connected`, async ({
    onTestFinished,
  }) => {
    const h = await sbb({}, { Orders: answer });
    onTestFinished(h.close);
    const failure = await failed(h, call(listTickets, {}));
    assert.ok(Schema.is(Schema.Struct({ _tag: Schema.String }))(failure));
    assert.equal(failure._tag, tag);
    const kept = await answered(h, call(listAccounts, { site: "sbb" }));
    assert.equal(kept.accounts[0]?.state, "connected");
  });
}

test("the profile is the name, customer number, address and language", async ({
  onTestFinished,
}) => {
  const h = await sbb();
  onTestFinished(h.close);
  assert.deepEqual(await answered(h, call(getProfile, {})), {
    address: "Musterweg 1, 3000 Bern, CH",
    customer_number: "123-456-789-0",
    language: "DE",
    name: "Ada Muster",
  });
});

test("companions and payment methods are asked for with the person's own role", async ({
  onTestFinished,
}) => {
  const h = await sbb();
  onTestFinished(h.close);
  assert.deepEqual(await answered(h, call(listTravellers, {})), {
    travellers: [{ name: "Bo Muster", travelcards: ["GA2KL"] }],
  });
  // The Half Fare PLUS that runs is there, the one that ran out is not.
  assert.deepEqual(await answered(h, call(listPaymentMethods, {})), {
    methods: [
      {
        code: "VIS",
        default: true,
        expires: "2028-06",
        kind: "card",
        label: "Visa •••• 0094",
      },
      {
        code: "PLU",
        default: false,
        expires: null,
        kind: "card",
        label: "Half Fare PLUS",
      },
      {
        code: "GUT",
        default: false,
        expires: "2027-01",
        kind: "voucher",
        label: "GUT",
      },
    ],
  });
  // Under its own name, "private" and an opaque value, web-sessions would withhold it.
  assert.match(QUERIES.Role, /\broleId: privateRoleId\b/u);
  const { roleId } = usual.Role.user;
  assert.deepEqual(
    h.asked.map(({ name, variables }) => [name, variables.userRoleId]),
    [
      ["Role", undefined],
      ["Companions", roleId],
      ["Role", undefined],
      ["PaymentMethods", roleId],
    ]
  );
});

test("a number SBB did not mask shows its last four digits alone", async ({
  onTestFinished,
}) => {
  const card = { ...visa, maskedPaymentCard: "4900000000000094" };
  const h = await sbb({
    PaymentMethods: {
      paymentData: { htaStatus: null, paymentCards: [card], vouchers: [] },
    },
  });
  onTestFinished(h.close);
  const { methods } = await answered(h, call(listPaymentMethods, {}));
  assert.equal(methods[0]?.label, "Visa •••• 0094");
});

const reads: readonly (readonly [
  Asked,
  string,
  Effect.Effect<unknown, unknown, IIIWorker>,
])[] = [
  [
    "Orders",
    "ordersAndSubscriptionsSummary",
    call(listTickets, {}).pipe(Effect.map(({ tickets }) => tickets)),
  ],
  [
    "Travelcards",
    "travelcardsSummary",
    call(listTravelcards, {}).pipe(Effect.map((all) => all.travelcards)),
  ],
  [
    "Companions",
    "coTravellers",
    call(listTravellers, {}).pipe(Effect.map(({ travellers }) => travellers)),
  ],
];
for (const [name, field, read] of reads) {
  test(`${name}: an empty list is SBB's own, and nothing else becomes one`, async ({
    onTestFinished,
  }) => {
    const empty = await sbb({ [name]: { [field]: [] } });
    onTestFinished(empty.close);
    assert.deepEqual(await answered(empty, read), []);
    for (const answer of [
      { json: { data: { [field]: null } } },
      { json: { data: {} } },
      { json: { data: null } },
      { json: {} },
      { json: { data: { [field]: [{ __typename: "Secret-word" }] } } },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one stand-in after the other
      const h = await sbb({}, { [name]: answer });
      onTestFinished(h.close);
      // oxlint-disable-next-line no-await-in-loop -- one stand-in after the other
      const failure = await failed(h, read);
      assert.ok(failure instanceof UnexpectedAnswer, String(failure));
      assert.equal(failure.asked, name);
      assert.ok(!failure.message.includes("Secret-word"));
    }
  });
}

test("a field of another shape is named, and what it held is not said", async ({
  onTestFinished,
}) => {
  const h = await sbb({
    Orders: {
      ordersAndSubscriptionsSummary: [
        order,
        { ...order, purchaseDate: "some day in secret" },
      ],
    },
  });
  onTestFinished(h.close);
  const failure = await failed(h, call(listTickets, {}));
  assert.ok(failure instanceof UnexpectedAnswer, String(failure));
  assert.match(failure.message, /purchaseDate/u);
  assert.ok(!JSON.stringify([failure, h.events]).includes("in secret"));
});

for (const [what, answer] of [
  [
    "a failure with status 200, beside data",
    {
      json: {
        data: usual.Orders,
        errors: [{ message: "Ada Muster is not known" }],
      },
    },
  ],
  ["another status", { json: { data: usual.Orders }, status: 500 }],
] as const) {
  test(`${what} is a refusal, and SBB's words are not passed on`, async ({
    onTestFinished,
  }) => {
    const h = await sbb({}, { Orders: answer });
    onTestFinished(h.close);
    const failure = await failed(h, call(listTickets, {}));
    assert.ok(failure instanceof SbbRefused, String(failure));
    assert.equal(failure.asked, "Orders");
    assert.ok(!JSON.stringify([failure, h.events]).includes("Ada"));
  });
}

test("a person who is signed out has to sign in, and SBB's API is asked nothing", async ({
  onTestFinished,
}) => {
  const h = await sbb();
  onTestFinished(h.close);
  h.signOut("personal");
  const failure = await failed(h, call(listTickets, { account: "personal" }));
  assert.ok(failure instanceof NeedsPerson, String(failure));
  assert.equal(failure.why, "signed_out");
  assert.deepEqual(h.asked, []);
});

test("neither the token nor anything SBB answered is on the wide events", async ({
  onTestFinished,
}) => {
  const h = await sbb();
  onTestFinished(h.close);
  await answered(h, call(listTickets, {}));
  await answered(h, call(getProfile, {}));
  const said = JSON.stringify(h.events);
  for (const word of [TOKEN, "Muster", "Lausanne", "123-456-789-0"]) {
    assert.ok(!said.includes(word), word);
  }
});

test("every document the worker can send only reads, and asks for nothing it must not return", () => {
  for (const [name, document] of Object.entries(QUERIES)) {
    assert.match(document, /^query \w+\(\$/u, name);
    // One operation each: nothing follows the closing brace of the first.
    assert.equal(document.match(/^\}/gmu)?.length, 1, name);
    assert.doesNotMatch(
      document,
      /birth|email|phone|\bcardNumber|discountCardNumber/iu,
      name
    );
  }
  assert.doesNotMatch(QUERIES.PaymentMethods, /name|custom/iu);
  const src = path.join(import.meta.dirname, "../src");
  for (const file of readdirSync(src, { encoding: "utf-8", recursive: true })) {
    if (file.endsWith(".ts")) {
      const text = readFileSync(path.join(src, file), "utf-8");
      assert.doesNotMatch(text, /mutation|subscription\s*[({]/iu, file);
    }
  }
});
