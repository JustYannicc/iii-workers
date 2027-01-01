import assert from "node:assert/strict";

import { CallFailed } from "iii-effect";
import { test } from "vitest";

import { FlightSearchFailed } from "../src/contracts.ts";
import {
  trip,
  returns,
  segment,
  outbound,
  inbound,
  offer,
  answer,
  envelope,
  run,
} from "./fixtures.ts";

test("one way sends only search fields, sorts before limiting and strips extra content", async () => {
  const { result, sent } = await run(
    envelope([
      offer,
      {
        ...offer,
        price: 69.5,
        inbound: null,
        bookingUrl: "https://www.kiwi.com/u/cheap",
      },
    ]),
    { ...trip, limit: 1 }
  );
  assert.deepEqual(sent, [
    {
      flyFrom: "CDG",
      flyTo: "LIS",
      adults: 1,
      cabinClass: "M",
      currency: "CHF",
      departureDate: "29/02/2096",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.offers, [
    {
      currency: "CHF",
      price: 69.5,
      bookingUrl: "https://www.kiwi.com/u/cheap",
      outbound: { ...outbound, segments: [segment] },
    },
  ]);
  assert.partialDeepStrictEqual(result.success, {
    total: 2,
    omitted: true,
    limited: 1,
    unreadable: 0,
    source: "Kiwi.com",
  });
  assert.ok(Number.isFinite(Date.parse(result.success.askedAt)));
  assert.doesNotMatch(JSON.stringify(result.success), /hidden/u);
});

test("return from JSON text includes the airline warning, link and local times", async () => {
  const payload = answer([{ ...offer, inbound }], "EUR");
  const { result, sent } = await run(
    { content: [{ type: "text", text: JSON.stringify(payload) }] },
    {
      ...trip,
      from: "Paris",
      to: "Lisbon",
      returns,
      currency: "EUR",
      cabin: "premium economy",
      adults: 2,
      maxStops: 0,
    }
  );
  assert.deepEqual(sent, [
    {
      flyFrom: "Paris",
      flyTo: "Lisbon",
      adults: 2,
      cabinClass: "W",
      currency: "EUR",
      departureDate: "29/02/2096",
      returnDate: "02/03/2096",
      max_sector_stopovers: 0,
    },
  ]);
  assert.ok(result._tag === "Success");
  const [first] = result.success.offers;
  assert.ok(first?.ticketWarning);
  assert.match(first.ticketWarning, /may be separate tickets/u);
  assert.deepEqual(first.inbound, inbound);
  assert.equal(first.currency, "EUR");
  assert.ok(result.success.googleFlightsUrl !== undefined);
  assert.equal(
    new URL(result.success.googleFlightsUrl).searchParams.get("curr"),
    "EUR"
  );
});

test("bad links, prices, times, carriers and missing legs are counted", async () => {
  const disguised = new URL("https://example.com/");
  disguised.username = "kiwi.com";
  const bad = [
    ...[
      "http://kiwi.com/u/example",
      "https://notkiwi.com/",
      "https://kiwi.com.example.com/",
      disguised.href,
      "data:text/plain,bad",
    ].map((bookingUrl) => ({ ...offer, bookingUrl })),
    { ...offer, price: -1 },
    { ...offer, outbound: { ...outbound, arrivalTime: "2096-02-30T12:00:00" } },
    {
      ...offer,
      outbound: {
        ...outbound,
        segments: [{ ...segment, carrierName: "<script>" }],
      },
    },
    { ...offer, inbound },
  ];
  const { result } = await run(envelope([...bad, offer]));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.unreadable, bad.length);
  assert.equal(result.success.offers.length, 1);
  assert.equal(result.success.omitted, true);
  assert.match(result.success.notices.join(" "), /Could not read/u);
  const onlyBad = await run(envelope([offer]), { ...trip, returns });
  assert.ok(onlyBad.result._tag === "Success");
  assert.partialDeepStrictEqual(onlyBad.result.success, {
    offers: [],
    total: 1,
    unreadable: 1,
    omitted: true,
  });
});

test("empty results keep a code-based link and explain missing city endpoints", async () => {
  const { result, sent } = await run(
    { content: [], structuredContent: answer([], "GBP") },
    trip,
    "GBP"
  );
  assert.ok(result._tag === "Success");
  assert.partialDeepStrictEqual(result.success, {
    total: 0,
    omitted: false,
    offers: [],
    unreadable: 0,
    notices: [],
  });
  assert.ok(result.success.googleFlightsUrl !== undefined);
  assert.equal(
    new URL(result.success.googleFlightsUrl).searchParams.get("curr"),
    "GBP"
  );
  assert.partialDeepStrictEqual(sent[0], { currency: "GBP" });
  const city = await run(envelope([]), { ...trip, to: "Lisbon" });
  assert.ok(city.result._tag === "Success");
  assert.equal(city.result.success.googleFlightsUrl, undefined);
  assert.match(city.result.success.notices.join(" "), /airport codes/u);
});

test("calendar mistakes fail before asking Kiwi", async () => {
  const cases = [
    [{ ...trip, departs: "2095-02-29" }, "invalid_date"],
    [{ ...trip, returns: "2096-04-31" }, "invalid_date"],
    [{ ...trip, departs: "1999-01-01" }, "past_date"],
    [{ ...trip, returns: "2096-02-28" }, "return_before_departure"],
  ] as const;
  await Promise.all(
    cases.map(async ([input, reason]) => {
      const { result, sent } = await run(envelope([]), input);
      assert.deepEqual(sent, []);
      assert.ok(
        result._tag === "Failure" &&
          result.failure instanceof FlightSearchFailed
      );
      assert.equal(result.failure.reason, reason);
      assert.doesNotMatch(result.failure.message, /2096|1999|CDG/u);
    })
  );
});

const failed = (code: string) =>
  new CallFailed({
    code,
    functionId: "mcp::kiwi::search-flight",
    message: "hidden",
  });

test("setup, refusal and unreadable replies stay distinct without echoing foreign text", async () => {
  const cases = [
    [failed("function_not_found"), "setup"],
    [failed("TIMEOUT"), "unavailable"],
    [
      { isError: true, content: [{ type: "text", text: "hidden" }] },
      "unavailable",
    ],
    [{ content: [], structuredContent: { error: "hidden" } }, "unavailable"],
    [{ content: [{ type: "text", text: '{"hidden":' }] }, "unreadable"],
    [
      { content: [], structuredContent: { ...answer([]), resultsCount: 2 } },
      "unreadable",
    ],
    [{ unexpected: "hidden" }, "unreadable"],
  ] as const;
  await Promise.all(
    cases.map(async ([reply, reason]) => {
      const { result } = await run(reply);
      assert.ok(
        result._tag === "Failure" &&
          result.failure instanceof FlightSearchFailed
      );
      assert.equal(result.failure.reason, reason);
      assert.doesNotMatch(result.failure.message, /hidden/u);
      if (reason === "setup") {
        assert.match(result.failure.message, /approve/u);
      }
    })
  );
});

test("connection airports and flight numbers survive, nonstop excludes them", async () => {
  const connection = {
    ...offer,
    outbound: {
      ...outbound,
      stops: 1,
      segments: [
        { ...segment, to: "MAD" },
        { ...segment, from: "MAD", flightNumber: "XY56" },
      ],
    },
  };
  const { result } = await run(envelope([connection]), {
    ...trip,
    maxStops: 1,
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.offers[0]?.outbound, connection.outbound);
  assert.equal(result.success.offers[0]?.ticketWarning, undefined);
  const nonstop = await run(envelope([connection]), { ...trip, maxStops: 0 });
  assert.ok(nonstop.result._tag === "Success");
  assert.equal(nonstop.result.success.unreadable, 1);
});

test("names of places around the world reach Kiwi as they are", async () => {
  const places = [
    "São Paulo",
    "St. John's",
    "Xi’an",
    "Genève-Cointrin",
    "東京",
  ];
  await Promise.all(
    places.map(async (from) => {
      const { result, sent } = await run(envelope([]), { ...trip, from });
      assert.equal(result._tag, "Success");
      assert.partialDeepStrictEqual(sent, [{ flyFrom: from }]);
    })
  );
});

test("the default limit is ten and invalid bounds never reach Kiwi", async () => {
  const { result } = await run(
    envelope(
      Array.from({ length: 12 }, (_, index) => ({
        ...offer,
        price: 12 - index,
      }))
    )
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.offers.length, 10);
  assert.equal(result.success.offers[0]?.price, 1);
  assert.equal(result.success.limited, 2);
  const cases = [
    { adults: 0 },
    { adults: 10 },
    { limit: 0 },
    { limit: 21 },
    { maxStops: -1 },
    { adults: 1.5 },
    { currency: "EU" },
    { from: "" },
    { from: " Paris" },
    { from: "Paris\nhidden" },
    { to: "https://example.com/hidden" },
    { to: "someone@example.com" },
    { to: "card 4242" },
    { to: "a".repeat(61) },
  ];
  await Promise.all(
    cases.map(async (invalid) => {
      const rejected = await run(envelope([]), { ...trip, ...invalid });
      assert.equal(rejected.result._tag, "Failure");
      assert.deepEqual(rejected.sent, []);
    })
  );
});
