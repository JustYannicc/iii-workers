import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call } from "iii-effect";

import {
  holidays,
  identify,
  searchAddresses,
  wasteCollections,
} from "../src/contracts.ts";
import { failure, run, success } from "./stand-in.ts";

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

await test("an address comes back as its parts, with its building id and municipality", async () => {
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

await test("the same question twice in a row asks the service once", async () => {
  const twice = Effect.all([
    call(searchAddresses, { query: "Bundesplatz 3 3011" }),
    call(searchAddresses, { query: "Bundesplatz 3 3011" }),
  ]);
  const { result, sent } = await run(twice, () => ({ json: ADDRESS }));
  assert.equal(success(result).length, 2);
  assert.equal(sent.length, 1);
});

await test("identify asks the geoportal about a point with a tolerance in meters", async () => {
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

await test("a layer id that is not one is refused before anything is sent", async () => {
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

await test("holidays of one canton, named in the language asked", async () => {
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

await test("waste collection by postcode, and NotPublished where nobody publishes it", async () => {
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
