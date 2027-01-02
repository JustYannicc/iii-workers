import { Buffer } from "node:buffer";

import { Schema } from "effect";

import { Airport } from "./contracts.ts";
import type { CabinClass, SearchInput } from "./contracts.ts";

// Only nonnegative varints and length-delimited fields occur in this search.
const varint = (value: number): number[] =>
  value < 128
    ? [value]
    : [128 + (value % 128), ...varint(Math.floor(value / 128))];

const integer = (field: number, value: number) => [
  ...varint(field * 8),
  ...varint(value),
];
const bytes = (field: number, value: Uint8Array | number[]) => [
  ...varint(field * 8 + 2),
  ...varint(value.length),
  ...value,
];
const airport = (field: number, code: string) =>
  bytes(field, [...integer(1, 1), ...bytes(2, Buffer.from(code))]);

const direction = (date: string, from: string, to: string, stops?: number) =>
  bytes(3, [
    ...bytes(2, Buffer.from(date)),
    ...(stops === undefined ? [] : integer(5, stops)),
    ...airport(13, from),
    ...airport(14, to),
  ]);

const cabins: Record<CabinClass, number> = {
  economy: 1,
  "premium economy": 2,
  business: 3,
  first: 4,
};

const isCode = Schema.is(Airport);
const endpoint = (place: string, found?: string) =>
  isCode(place.toUpperCase()) ? place.toUpperCase() : found;

interface Options {
  readonly currency: string;
  readonly language: string;
  readonly country: string;
}

export const googleLink = (
  trip: SearchInput,
  options: Options,
  route?: { readonly from: string; readonly to: string }
) => {
  const from = endpoint(trip.from, route?.from);
  const to = endpoint(trip.to, route?.to);
  if (from === undefined || to === undefined) {
    return;
  }
  const fields = [
    ...integer(1, 28),
    ...integer(2, 2),
    ...direction(trip.departs, from, to, trip.maxStops),
    ...(trip.returns === undefined
      ? []
      : direction(trip.returns, to, from, trip.maxStops)),
    ...Array.from({ length: trip.adults ?? 1 }, () => integer(8, 1)).flat(),
    ...integer(9, cabins[trip.cabin ?? "economy"]),
    ...integer(14, 1),
    ...integer(19, trip.returns === undefined ? 2 : 1),
  ];
  const url = new URL("https://www.google.com/travel/flights/search");
  url.searchParams.set("tfs", Buffer.from(fields).toString("base64url"));
  url.searchParams.set("hl", options.language);
  url.searchParams.set("gl", options.country);
  url.searchParams.set("curr", options.currency);
  return url.href;
};
