import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { CallFailed, call, serve, testLayer } from "iii-effect";

import { search } from "../src/contracts.ts";
import type { SearchInput } from "../src/contracts.ts";
import { ReadText } from "../src/kiwi-tools.ts";
import { searchLive } from "../src/search.ts";
import { settings } from "../src/settings.ts";

export const trip = { from: "CDG", to: "LIS", departs: "2096-02-29" };
export const returns = "2096-03-02";
export const segment = {
  from: "CDG",
  to: "LIS",
  carrier: "XY",
  carrierName: "Example Air",
  flightNumber: "XY42",
};
export const outbound = {
  from: "CDG",
  to: "LIS",
  departureTime: `${trip.departs}T07:00:00`,
  arrivalTime: `${trip.departs}T09:00:00`,
  stops: 0,
  durationSeconds: 10_800,
  segments: [{ ...segment, privateNote: "hidden" }],
};
export const inbound = {
  from: "LIS",
  to: "CDG",
  departureTime: `${returns}T20:00:00`,
  arrivalTime: `${returns}T23:45:00`,
  stops: 0,
  durationSeconds: 9900,
  segments: [
    {
      from: "LIS",
      to: "CDG",
      carrier: "AB",
      carrierName: "Air Example",
      flightNumber: "AB321",
    },
  ],
};
export const offer = {
  outbound,
  price: 100,
  bookingUrl: "https://kiwi.com/u/example",
  note: "hidden",
};
export const answer = (itineraries: unknown[], currency = "CHF") => ({
  currency,
  itineraries,
  resultsCount: itineraries.length,
  error: null,
  query: "hidden",
});
export const envelope = (rows: unknown[]) => ({
  content: [{ type: "text", text: "hidden" }],
  structuredContent: answer(rows),
});

type KiwiReply =
  | CallFailed
  | {
      readonly content: readonly unknown[];
      readonly structuredContent?: unknown;
      readonly isError?: boolean;
    }
  | { readonly unexpected: string };

export const run = async (
  reply: KiwiReply,
  input: SearchInput = trip,
  currency = "CHF"
) => {
  const sent: unknown[] = [];
  const events: unknown[] = [];
  const worker = serve(searchLive).pipe(
    Layer.provide(settings.of({ currency, country: "CH", language: "en" })),
    Layer.provide(
      Layer.succeed(ReadText, { ownMetadata: [], sha256: undefined })
    ),
    Layer.provideMerge(
      testLayer({
        name: "flights",
        onEvent: (event) => {
          events.push(event);
        },
        intercept: (made, proceed) => {
          if (made.functionId !== "mcp::kiwi::search-flight") {
            return proceed;
          }
          sent.push(made.payload);
          return reply instanceof CallFailed
            ? Effect.fail(reply)
            : Effect.succeed(reply);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(call(search, input)).pipe(Effect.provide(worker))
  );
  assert.doesNotMatch(
    JSON.stringify(events),
    /hidden|CDG|LIS|2096-|29\/02\/2096|Paris|Lisbon/u
  );
  return { result, sent };
};
