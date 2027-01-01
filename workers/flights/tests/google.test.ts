import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

import { test } from "vitest";

import { googleLink } from "../src/google.ts";

const fields = (data: Buffer) => {
  let offset = 0;
  const read = () => {
    let result = 0;
    let factor = 1;
    while (offset < data.length) {
      const byte = data.readUInt8(offset);
      offset += 1;
      result += (byte % 128) * factor;
      if (byte < 128) {
        return result;
      }
      factor *= 128;
    }
    return assert.fail("Unfinished varint");
  };
  const numbers = new Map<number, number[]>();
  const messages = new Map<number, Buffer[]>();
  while (offset < data.length) {
    const key = read();
    const field = Math.floor(key / 8);
    if (key % 8 === 0) {
      numbers.set(field, [...(numbers.get(field) ?? []), read()]);
    } else {
      assert.equal(key % 8, 2);
      const length = read();
      assert.ok(offset + length <= data.length);
      messages.set(field, [
        ...(messages.get(field) ?? []),
        data.subarray(offset, offset + length),
      ]);
      offset += length;
    }
  }
  return { numbers, messages };
};

const decode = (link: string | undefined) => {
  assert.ok(link !== undefined);
  const { searchParams, origin, pathname } = new URL(link);
  assert.equal(
    origin + pathname,
    "https://www.google.com/travel/flights/search"
  );
  assert.equal(searchParams.get("gl"), "FR");
  assert.equal(searchParams.get("hl"), "fr");
  assert.equal(searchParams.get("curr"), "EUR");
  const encoded = searchParams.get("tfs");
  assert.ok(encoded !== null);
  assert.match(encoded, /^[-_A-Za-z0-9]+$/u);
  const root = fields(Buffer.from(encoded, "base64url"));
  const directions = root.messages.get(3)?.map((message) => {
    const leg = fields(message);
    const code = (field: number) => {
      const value = leg.messages.get(field)?.[0];
      assert.ok(value);
      const location = fields(value);
      assert.deepEqual(location.numbers.get(1), [1]);
      return location.messages.get(2)?.[0]?.toString();
    };
    return {
      from: code(13),
      to: code(14),
      date: leg.messages.get(2)?.[0]?.toString(),
      stops: leg.numbers.get(5),
    };
  });
  return { directions, numbers: root.numbers };
};

const options = { country: "FR", language: "fr", currency: "EUR" };
const trip = { from: "cdg", to: "LIS", departs: "2096-02-29" };

test("one way leaves the stop count out of the search", () => {
  const { directions, numbers } = decode(googleLink(trip, options));
  assert.deepEqual(directions, [
    { from: "CDG", to: "LIS", date: trip.departs, stops: undefined },
  ]);
  assert.deepEqual(
    numbers,
    new Map([
      [1, [28]],
      [2, [2]],
      [8, [1]],
      [9, [1]],
      [14, [1]],
      [19, [2]],
    ])
  );
});

test("return reverses the airports with explicit nonstop and one field per adult", () => {
  const returns = "2096-03-03";
  const { directions, numbers } = decode(
    googleLink(
      {
        ...trip,
        from: "Paris",
        to: "Lisbon",
        returns,
        adults: 2,
        cabin: "business",
        maxStops: 0,
      },
      options,
      { from: "CDG", to: "LIS" }
    )
  );
  assert.deepEqual(directions, [
    { from: "CDG", to: "LIS", date: trip.departs, stops: [0] },
    { from: "LIS", to: "CDG", date: returns, stops: [0] },
  ]);
  assert.deepEqual(numbers.get(8), [1, 1]);
  assert.deepEqual(numbers.get(9), [3]);
  assert.deepEqual(numbers.get(19), [1]);
});
