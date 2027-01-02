import { Effect, Option, Predicate, Schema } from "effect";
import type { Mutable } from "effect/Types";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { CallFailed } from "iii-effect/contract";

import { Currency } from "./contracts.ts";
import type { CabinClass, SearchInput } from "./contracts.ts";
import { kiwiDate } from "./dates.ts";

const kiwi = defineFunction({
  id: "mcp::kiwi::search-flight",
  description: "Search Kiwi.com for flight offers.",
  input: Schema.Struct({
    flyFrom: Schema.String,
    flyTo: Schema.String,
    departureDate: Schema.String,
    returnDate: Schema.optionalKey(Schema.String),
    adults: Schema.Int,
    max_sector_stopovers: Schema.optionalKey(Schema.Int),
    cabinClass: Schema.Literals(["M", "W", "C", "F"]),
    currency: Currency,
  }),
  output: Schema.Struct({
    content: Schema.Array(Schema.Unknown),
    structuredContent: Schema.optionalKey(Schema.Unknown),
    isError: Schema.optionalKey(Schema.Boolean),
  }),
});

const codes = {
  economy: "M",
  "premium economy": "W",
  business: "C",
  first: "F",
} as const satisfies Record<CabinClass, string>;

class KiwiFailure extends Schema.TaggedError<KiwiFailure>()("KiwiFailure", {
  reason: Schema.Literals([
    "setup",
    "refused",
    "failed",
    "unreadable",
    "unavailable",
  ]),
}) {}

const failure = ({ code }: CallFailed) => {
  if (code === "function_not_found" || code === "FORBIDDEN") {
    return new KiwiFailure({ reason: "setup" });
  }
  if (code === "invalid_output") {
    return new KiwiFailure({ reason: "unreadable" });
  }
  // mcp-client hands over a tool's refusal and its own broken connection as the same failure.
  // Only its text, Kiwi's own, would tell them apart, and that is never read.
  return new KiwiFailure({
    reason: code === "invocation_failed" ? "failed" : "unavailable",
  });
};

const Answer = Schema.Struct({
  currency: Currency,
  resultsCount: Schema.Natural,
  itineraries: Schema.Array(Schema.Unknown),
});
const decode = Schema.decodeUnknownOption(Answer);
const decodeText = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("text"),
    text: Schema.fromJsonString(Schema.Unknown),
  })
);
const hasError = Schema.is(
  Schema.Struct({
    error: Schema.Unknown.check(Schema.makeFilter(Predicate.isNotNullish)),
  })
);

// mcp-client may keep only content. Kiwi repeats the object as one JSON text block.
const answer = ({
  content,
  structuredContent,
  isError,
}: typeof kiwi.output.Type) => {
  const data =
    structuredContent === undefined && content.length === 1
      ? Option.getOrUndefined(decodeText(content[0]))?.text
      : structuredContent;
  if (isError === true || hasError(data)) {
    return Effect.fail(new KiwiFailure({ reason: "refused" }));
  }
  const parsed = decode(data);
  if (
    Option.isNone(parsed) ||
    parsed.value.resultsCount !== parsed.value.itineraries.length
  ) {
    return Effect.fail(new KiwiFailure({ reason: "unreadable" }));
  }
  return Effect.succeed(parsed.value);
};

export const findOffers = (trip: SearchInput, currency: string) => {
  const request: Mutable<typeof kiwi.input.Type> = {
    flyFrom: trip.from,
    flyTo: trip.to,
    departureDate: kiwiDate(trip.departs),
    adults: trip.adults ?? 1,
    cabinClass: codes[trip.cabin ?? "economy"],
    currency,
  };
  if (trip.returns !== undefined) {
    request.returnDate = kiwiDate(trip.returns);
  }
  if (trip.maxStops !== undefined) {
    request.max_sector_stopovers = trip.maxStops;
  }
  return call(kiwi, request, { timeout: "120 seconds" }).pipe(
    Effect.mapError(failure),
    Effect.flatMap(answer)
  );
};
