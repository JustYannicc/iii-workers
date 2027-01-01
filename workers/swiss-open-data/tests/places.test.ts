import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  holidays,
  identify,
  searchAddresses,
  searchLayers,
  wasteCollections,
} from "../src/contracts.ts";
import { failure, run, success } from "./stand-in.ts";
import type { Sent } from "./stand-in.ts";

const ADDRESS = {
  results: [
    {
      attrs: {
        detail: "bundesplatz 3 3011 bern 351 bern ch be",
        featureId: "2242547_0",
        label: "Bundesplatz 3 <b>3011 Bern</b>",
        lat: 47.367347,
        lon: 8.539949,
      },
    },
  ],
};

test("an address comes back as its parts, with its building id and municipality", async () => {
  const { result, sent } = await run(
    call(searchAddresses, { query: "Bundesplatz 3 3011" }),
    () => ({
      json: ADDRESS,
    })
  );
  assert.equal(sent[0]?.url.searchParams.get("origins"), "address");
  assert.deepEqual(success(result).addresses[0], {
    building_id: "2242547",
    canton: "BE",
    label: "Bundesplatz 3, 3011 Bern",
    location: { latitude: 47.367347, longitude: 8.539949 },
    municipality_number: 351,
    number: "3",
    postcode: "3011",
    street: "Bundesplatz",
    town: "Bern",
  });
});

test("the same question twice in a row asks the service once", async () => {
  const twice = Effect.all([
    call(searchAddresses, { query: "Bundesplatz 3 3011" }),
    call(searchAddresses, { query: "Bundesplatz 3 3011" }),
  ]);
  const { result, sent } = await run(twice, () => ({ json: ADDRESS }));
  assert.equal(success(result).length, 2);
  assert.equal(sent.length, 1);
});

test("identify asks the geoportal about a point with a tolerance in meters", async () => {
  const { result, sent } = await run(
    call(identify, {
      at: { latitude: 47.367, longitude: 8.54 },
      layers: ["ch.bfs.gebaeude_wohnungs_register"],
      tolerance_meters: 20,
    }),
    () => ({
      json: {
        results: [
          {
            attributes: { egid: "2242547", gbauj: 1974 },
            featureId: "2242547_0",
            layerBodId: "ch.bfs.gebaeude_wohnungs_register",
          },
        ],
      },
    })
  );
  const query = sent[0]?.url.searchParams;
  assert.equal(query?.get("layers"), "all:ch.bfs.gebaeude_wohnungs_register");
  assert.equal(query?.get("geometry"), "8.54,47.367");
  assert.equal(query?.get("tolerance"), "20");
  assert.deepEqual(success(result).features[0]?.attributes, {
    egid: "2242547",
    gbauj: 1974,
  });
});

test("a layer id that is not one is refused before anything is sent", async () => {
  const { result, sent } = await run(
    call(identify, {
      at: { latitude: 47, longitude: 8 },
      layers: ["all:../x"],
    }),
    () => ({ json: { results: [] } })
  );
  assert.equal((failure(result) as { _tag: string })._tag, "NotFound");
  assert.equal(sent.length, 0);
});

test("holidays of one canton, named in the language asked", async () => {
  const { result, sent } = await run(
    call(holidays, {
      canton: "BE",
      from: "2026-12-01",
      language: "de",
      to: "2027-01-10",
    }),
    () => ({
      json: [
        {
          endDate: "2027-01-02",
          name: [
            { language: "EN", text: "Berchtold's Day" },
            { language: "DE", text: "Berchtoldstag" },
          ],
          nationwide: false,
          startDate: "2027-01-02",
          subdivisions: [{ code: "CH-BE", shortName: "BE" }],
        },
      ],
    })
  );
  assert.equal(sent[0]?.url.pathname, "/PublicHolidays");
  assert.equal(sent[0]?.url.searchParams.get("subdivisionCode"), "CH-BE");
  assert.deepEqual(success(result).holidays[0], {
    cantons: ["BE"],
    ends: "2027-01-02",
    name: "Berchtoldstag",
    nationwide: false,
    starts: "2027-01-02",
  });
});

test("waste collection by postcode, and NotPublished where nobody publishes it", async () => {
  const known = await run(
    call(wasteCollections, {
      from: "2026-12-11",
      kinds: ["paper"],
      postcode: "9000",
      to: "2026-12-20",
    }),
    () => ({
      json: {
        result: [
          {
            area: "9000",
            date: "2026-12-16",
            description: "",
            station: "Marktplatz",
            waste_type: "paper",
          },
          {
            area: "9000",
            date: "2026-12-17",
            description: null,
            station: "",
            waste_type: "glass",
          },
        ],
      },
    })
  );
  assert.deepEqual(known.sent[0]?.url.searchParams.getAll("types"), ["paper"]);
  assert.deepEqual(success(known.result).collections, [
    {
      area: "9000",
      date: "2026-12-16",
      kind: "paper",
      note: null,
      place: "Marktplatz",
    },
    // OpenERZ's own kinds pass its filter; one it has no name for is dropped here.
  ]);

  const other = await run(
    call(wasteCollections, {
      from: "2026-12-11",
      kinds: ["other"],
      postcode: "9000",
      to: "2026-12-20",
    }),
    () => ({
      json: {
        result: [
          { area: "9000", date: "2026-12-16", waste_type: "paper" },
          { area: "9000", date: "2026-12-17", waste_type: "glass" },
        ],
      },
    })
  );
  assert.equal(other.sent[0]?.url.searchParams.has("types"), false);
  assert.deepEqual(
    success(other.result).collections.map((each) => each.kind),
    ["other"]
  );

  const unknown = await run(
    call(wasteCollections, { postcode: "1200" }),
    () => ({ json: { result: [] } })
  );
  assert.equal(
    (failure(unknown.result) as { _tag: string })._tag,
    "NotPublished"
  );
  assert.equal(unknown.sent.length, 2);
});

/** A postcode with two areas and a collection in each, every day from 1 January 2027. */
const calendar = (days: number) =>
  Array.from({ length: days * 2 }, (_, index) => ({
    area: index % 2 === 0 ? "north" : "south",
    date: new Date(Date.UTC(2027, 0, 1 + Math.floor(index / 2)))
      .toISOString()
      .slice(0, 10),
    description: "Household waste in the bags with the town's sticker",
    waste_type: "waste",
  }));

test("bin days too many for one answer end at a whole day, and the next one is said", async () => {
  const all = calendar(365);
  /** Every collection from a day on, asked for again from each `next_from`, and the calls it took. */
  const readOn = async (
    from: string,
    calls = 1
  ): Promise<{ calls: number; seen: string[] }> => {
    assert.ok(calls < 10, "asking again never ends");
    const { result } = await run(
      call(wasteCollections, { from, postcode: "9500", to: "2027-12-31" }),
      ({ url }) => {
        const rest = all.filter(
          ({ date }) => date >= (url.searchParams.get("start") ?? "")
        );
        return {
          json: { _metadata: { total_count: rest.length }, result: rest },
        };
      }
    );
    const answer = success(result);
    assert.ok(JSON.stringify(answer).length < 70_000);
    const seen = answer.collections.map(({ area, date }) => `${date} ${area}`);
    if (answer.next_from === null) {
      return { calls, seen };
    }
    const rest = await readOn(answer.next_from, calls + 1);
    return { calls: rest.calls, seen: [...seen, ...rest.seen] };
  };
  const { calls, seen } = await readOn("2027-01-01");
  assert.ok(calls > 1);
  assert.deepEqual(
    seen,
    all.map(({ area, date }) => `${date} ${area}`)
  );
});

test("bin days the service itself cut are said to go on", async () => {
  const { result } = await run(
    call(wasteCollections, { from: "2027-01-01", postcode: "9500" }),
    () => ({
      json: { _metadata: { total_count: 9 }, result: calendar(3).slice(0, 5) },
    })
  );
  const answer = success(result);
  assert.equal(answer.next_from, "2027-01-03");
  assert.equal(answer.collections.length, 4);
});

test("bin days that fit say that nothing is missing", async () => {
  const { result } = await run(
    call(wasteCollections, { from: "2027-01-01", postcode: "9500" }),
    () => ({ json: { _metadata: { total_count: 6 }, result: calendar(3) } })
  );
  assert.equal(success(result).next_from, null);
  assert.equal(success(result).collections.length, 6);
});

/** The geoportal's search with this many matches, as many of them as asked for and it ever gives. */
const matches =
  (
    count: number,
    most: number,
    attrs: Readonly<Record<string, string | number>>
  ) =>
  (sent: Sent) => ({
    json: {
      results: Array.from(
        {
          length: Math.min(
            count,
            most,
            Number(sent.url.searchParams.get("limit"))
          ),
        },
        () => ({ attrs })
      ),
    },
  });

test("addresses and layers say when others fit too", async () => {
  const [address] = ADDRESS.results;
  const attrs = address?.attrs ?? {};
  const layer = { label: "<b>Water</b>", layer: "ch.bafu.water" };
  const found = await Promise.all([
    run(call(searchAddresses, { query: "x" }), matches(5, 50, attrs)),
    run(call(searchAddresses, { query: "x" }), matches(6, 50, attrs)),
  ]);
  assert.deepEqual(
    found.map(({ result }) => {
      const answer = success(result);
      return [answer.addresses.length, answer.more];
    }),
    [
      [5, false],
      [5, true],
    ]
  );
  const layers = await Promise.all([
    run(call(searchLayers, { query: "x" }), matches(10, 30, layer)),
    run(call(searchLayers, { query: "x" }), matches(11, 30, layer)),
    run(call(searchLayers, { limit: 30, query: "x" }), matches(40, 30, layer)),
  ]);
  assert.deepEqual(
    layers.map(({ result }) => {
      const answer = success(result);
      return [answer.layers.length, answer.more];
    }),
    [
      [10, false],
      [10, true],
      [30, true],
    ]
  );
});

const features = (count: number, text: string) => () => ({
  json: {
    results: Array.from({ length: count }, (_, index) => ({
      attributes: { text },
      featureId: index,
      layerBodId: "ch.x",
    })),
  },
});

test("identify says when more lies there than one answer holds", async () => {
  const ask = call(identify, {
    at: { latitude: 47, longitude: 8 },
    layers: ["ch.x"],
  });
  const [few, full, long] = await Promise.all([
    run(ask, features(3, "")),
    run(ask, features(200, "")),
    run(ask, features(100, "x".repeat(1000))),
  ]);
  assert.equal(few.sent[0]?.url.searchParams.get("limit"), "200");
  assert.deepEqual(
    [few, full, long].map(({ result }) => success(result).more),
    [false, true, true]
  );
  assert.ok(JSON.stringify(success(long.result)).length < 70_000);
});
