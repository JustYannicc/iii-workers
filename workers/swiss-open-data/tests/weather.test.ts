import assert from "node:assert/strict";

import { call, memoryState } from "iii-effect";
import { test } from "vitest";

import { forecast, SourceUnavailable, warnings } from "../src/contracts.ts";
import { failure, run, success } from "./stand-in.ts";
import type { Answer, Sent } from "./stand-in.ts";

const POINTS = [
  "point_id;point_type_id;station_abbr;postal_code;point_name;point_type_de;point_type_fr;point_type_it;point_type_en;point_height_masl;point_coordinates_lv95_east;point_coordinates_lv95_north;point_coordinates_wgs84_lat;point_coordinates_wgs84_lon",
  "71;1;BER;;Bern / Zollikofen;Station;Station;Stazione;Station;552.0;0;0;46.990744;7.464061",
  "59;1;INT;;Interlaken;Station;Station;Stazione;Station;577.0;0;0;46.672;7.87",
  "301100;2;;3011;Bern;Zentrum Postleitzahl;Centre code postal;Centro codice postale;Postal code center;540.0;0;0;46.948;7.447",
].join("\n");

const FILES = "https://data.geo.admin.ch/ch.meteoschweiz.ogd-local-forecasting";

const asset = (
  runId: string,
  parameter: string
): [string, { href: string }] => [
  `vnut12.lssw.${runId}.${parameter}.csv`,
  { href: `${FILES}/x/vnut12.lssw.${runId}.${parameter}.csv` },
];

// The newest run lacks the symbol file: the one before is the newest complete run.
const ITEMS = {
  features: [
    {
      assets: Object.fromEntries([
        ...["tre200dn", "tre200dx", "rka150d0", "jp2000d0"].map((each) =>
          asset("209912310600", each)
        ),
        ...["tre200dn", "tre200dx", "rka150d0"].map((each) =>
          asset("209912310700", each)
        ),
      ]),
      id: "20991231-ch",
    },
  ],
};

const daily = (parameter: string, values: [string, string][]) =>
  [
    `point_id;point_type_id;Date;${parameter}`,
    ...values.map(([day, value]) => `71;1;${day}0000;${value}`),
    "59;1;209912310000;99",
  ].join("\n");

const forecastAnswers = (sent: Sent) => {
  const path = sent.url.pathname;
  if (path.endsWith("meta_point.csv")) {
    // MeteoSwiss writes its point list in Latin-1.
    return { latin1: true, text: POINTS };
  }
  if (path.endsWith("/items")) {
    return { json: ITEMS };
  }
  if (path.includes(".209912310700.")) {
    throw new Error("an incomplete run was read");
  }
  const parameter =
    /\.(?<parameter>[a-z0-9]{8})\.csv$/u.exec(path)?.groups?.parameter ?? "";
  const values: Record<string, [string, string][]> = {
    jp2000d0: [
      ["20991231", "17"],
      ["21000101", "2"],
    ],
    rka150d0: [
      ["20991231", "5.0"],
      ["21000101", "0.0"],
    ],
    tre200dn: [
      ["20991231", "2.3"],
      ["21000101", "-0.7"],
    ],
    tre200dx: [
      ["20991231", "7.2"],
      ["21000101", "4.9"],
    ],
  };
  return { text: daily(parameter, values[parameter] ?? []) };
};

test("a postcode's forecast is its nearest station's, from the newest complete run", async () => {
  const { result } = await run(
    call(forecast, { days: 2, postcode: "3011" }),
    forecastAnswers
  );
  const answer = success(result);
  assert.equal(answer.station.name, "Bern / Zollikofen");
  assert.deepEqual(answer.place, { height_meters: 540, name: "Bern" });
  assert.equal(answer.station.above_place_meters, 12);
  assert.equal(answer.caution, null);
  assert.ok(
    answer.station.distance_meters > 1000 &&
      answer.station.distance_meters < 6000
  );
  assert.equal(answer.issued, "2099-12-31T06:00Z");
  // Days before today are dropped; 2099 is always ahead.
  assert.deepEqual(answer.days[1], {
    date: "2100-01-01",
    high_celsius: 4.9,
    low_celsius: -0.7,
    precipitation_mm: 0,
    symbol: 2,
  });
});

const HEADER = POINTS.slice(0, POINTS.indexOf("\n"));
const EGGISHORN = "904;1;EGH;;Eggishorn;S;S;S;S;2892.0;0;0;46.4265;8.0926";
const FIESCHERTAL = "905;1;FIT;;Fieschertal;S;S;S;S;1203.0;0;0;46.4275;8.1463";
const LAX = "399400;2;;3994;Lax;P;P;P;P;1057.0;0;0;46.388894;8.117236";

/** MeteoSwiss with these points, and the federal elevation model with this answer. */
const withPoints =
  (points: readonly string[], height?: Answer) =>
  (sent: Sent): Answer | undefined => {
    if (sent.url.pathname.endsWith("meta_point.csv")) {
      return { latin1: true, text: [HEADER, ...points].join("\n") };
    }
    return sent.url.host === "api3.geo.admin.ch"
      ? height
      : forecastAnswers(sent);
  };

test("a village gets the station at its height, not a nearer one on the summit", async () => {
  const { result } = await run(
    call(forecast, { postcode: "3994" }),
    withPoints([EGGISHORN, FIESCHERTAL, LAX])
  );
  const { caution, place, station } = success(result);
  assert.equal(station.name, "Fieschertal");
  assert.equal(station.above_place_meters, 146);
  assert.deepEqual(place, { height_meters: 1057, name: "Lax" });
  assert.equal(caution, null);
});

test("a forecast from a station much higher up says so", async () => {
  const { result } = await run(
    call(forecast, { postcode: "3994" }),
    withPoints([EGGISHORN, LAX])
  );
  const { caution, station } = success(result);
  assert.equal(station.above_place_meters, 1835);
  assert.match(caution ?? "", /1835 m higher .* 12 degrees warmer/u);
});

test("a point's height comes from the federal elevation model", async () => {
  const near = { latitude: 46.388894, longitude: 8.117236 };
  const known = await run(
    call(forecast, { near }),
    withPoints([EGGISHORN, FIESCHERTAL], { json: { height: "1057.3" } })
  );
  assert.equal(success(known.result).station.name, "Fieschertal");
  const asked = known.sent.find(({ url }) => url.pathname.endsWith("/height"));
  // MeteoSwiss's own list has Lax at 2652199, 1137729.
  const easting = Number(asked?.url.searchParams.get("easting"));
  const northing = Number(asked?.url.searchParams.get("northing"));
  assert.ok(Math.abs(easting - 2_652_199) <= 2, String(easting));
  assert.ok(Math.abs(northing - 1_137_729) <= 2, String(northing));

  const unknown = await run(
    call(forecast, { near }),
    withPoints([EGGISHORN, FIESCHERTAL], { status: 400, text: "out of bounds" })
  );
  const answer = success(unknown.result);
  assert.equal(answer.place.height_meters, null);
  assert.equal(answer.station.above_place_meters, null);
  assert.match(answer.caution ?? "", /isn't known/u);
});

test("a station far away says so", async () => {
  const { result } = await run(
    call(forecast, { postcode: "3994" }),
    withPoints(["59;1;INT;;Interlaken;S;S;S;S;1000.0;0;0;46.672;7.87", LAX])
  );
  assert.match(success(result).caution ?? "", /3\d km away/u);
});

test("an unknown postcode is NotFound", async () => {
  const { result } = await run(
    call(forecast, { postcode: "9999" }),
    forecastAnswers
  );
  assert.equal((failure(result) as { _tag: string })._tag, "NotFound");
});

const info = (language: string, extra: Record<string, unknown> = {}) => ({
  area: [
    {
      altitude: 1400,
      areaDesc: "Küblis-Klosters",
      polygon: ["46.8,9.8 46.9,9.8 46.9,9.95 46.8,9.95 46.8,9.8"],
    },
  ],
  certainty: "Likely",
  description: `snow (${language})`,
  event: language === "de" ? "Starker Schneefall" : "Heavy snowfall",
  expires: "2099-12-31T23:00:00+00:00",
  headline: "Heavy snowfall",
  language,
  onset: "2099-12-30T11:00:00+00:00",
  parameter: [{ value: "3; orange; Severe", valueName: "awareness_level" }],
  senderName: "MeteoSwiss",
  severity: "Severe",
  ...extra,
});

const FEED = {
  warnings: [
    {
      alert: {
        identifier: "alert-1",
        info: [info("en"), info("de")],
        msgType: "Alert",
      },
    },
    {
      alert: {
        identifier: "alert-2",
        info: [info("en", { expires: "2000-01-01T00:00:00+00:00" })],
        msgType: "Alert",
      },
    },
    { alert: { identifier: "alert-3", info: [info("en")], msgType: "Cancel" } },
    {
      alert: {
        identifier: "alert-4",
        info: [
          info("en", {
            parameter: [
              { value: "1; green; Minor", valueName: "awareness_level" },
            ],
          }),
        ],
        msgType: "Alert",
      },
    },
  ],
};

test("warnings: in force, at the point, at the level asked, in the language asked", async () => {
  const inside = await run(
    call(warnings, {
      language: "de",
      near: { latitude: 46.85, longitude: 9.88 },
    }),
    () => ({ json: FEED })
  );
  const found = success(inside.result).warnings;
  assert.equal(found.length, 1);
  assert.equal(found[0]?.event, "Starker Schneefall");
  assert.equal(found[0]?.level, 3);
  assert.equal(found[0]?.color, "orange");
  assert.equal(found[0]?.above_meters, 1400);

  const outside = await run(
    call(warnings, { near: { latitude: 47.37, longitude: 8.54 } }),
    () => ({
      json: FEED,
    })
  );
  assert.equal(success(outside.result).warnings.length, 0);

  const everything = await run(call(warnings, { minimum_level: 1 }), () => ({
    json: FEED,
  }));
  assert.equal(success(everything.result).warnings.length, 2);
});

/** A storm over this many regions: level 4 in every fifth, level 3 in the others. */
const storm = (regions: number, text: string) => ({
  warnings: Array.from({ length: regions }, (_, index) => ({
    alert: {
      identifier: `storm-${index}`,
      info: [
        info("en", {
          description: text,
          event: index % 5 === 0 ? "Very strong gale" : "Strong gale",
          instruction: text,
          parameter: [
            {
              value: index % 5 === 0 ? "4; red; Extreme" : "3; orange; Severe",
              valueName: "awareness_level",
            },
          ],
        }),
      ],
      msgType: "Alert",
    },
  })),
});

test("all of Switzerland on a stormy day is a short answer that says what it left out", async () => {
  const text = "Stay away from forests. ".repeat(50);
  const feed = () => ({ json: storm(400, text) });
  const unasked = await run(call(warnings, {}), feed);
  const short = success(unasked.result);
  assert.equal(short.total, 400);
  assert.equal(short.warnings.length, 50);
  assert.ok(short.warnings.every(({ level }) => level === 4));
  assert.equal(short.warnings[0]?.description, null);
  assert.equal(short.warnings[0]?.instruction, null);
  assert.deepEqual(short.left_out, [
    { event: "Very strong gale", level: 4, regions: 30 },
    { event: "Strong gale", level: 3, regions: 320 },
  ]);

  // However much is asked for, the answer stays one that a chat takes.
  const asked = await run(call(warnings, { limit: 500, texts: true }), feed);
  const full = success(asked.result);
  assert.equal(full.warnings[0]?.description, text);
  assert.ok(full.warnings.length > 10);
  assert.ok(JSON.stringify(full).length < 70_000);
  const left = full.left_out.reduce((sum, { regions }) => sum + regions, 0);
  assert.equal(full.warnings.length + left, 400);
});

test("a place's warnings come with their texts, and nothing is left out", async () => {
  const { result } = await run(
    call(warnings, { near: { latitude: 46.85, longitude: 9.88 } }),
    () => ({ json: FEED })
  );
  const answer = success(result);
  assert.equal(answer.warnings[0]?.description, "snow (en)");
  assert.equal(answer.total, 1);
  assert.deepEqual(answer.left_out, []);
});

test("the warnings of a stormy day are read, although the feed is twice its usual size", async () => {
  const { result } = await run(
    call(warnings, {}),
    () => ({ json: { ...FEED, padding: "x".repeat(18_300_000) } }),
    {},
    { webMaxBytes: 40 * 1_048_576 }
  );
  assert.equal(success(result).warnings.length, 1);
});

const busy = () => ({ status: 503, text: "busy" });

test("warnings say when they were read, and a failure when they last could be", async () => {
  const state = memoryState();
  const before = Date.now();
  const read = await run(
    call(warnings, {}),
    () => ({ json: FEED }),
    {},
    { state }
  );
  const at = success(read.result).read_at;
  assert.ok(Date.parse(at) >= before - 1 && Date.parse(at) <= Date.now());

  const second = await run(call(warnings, {}), busy, {}, { state });
  const failed = failure(second.result);
  assert.ok(failed instanceof SourceUnavailable);
  assert.equal(failed.last_read, at);
  assert.ok(failed.message.includes(at));

  const third = await run(call(warnings, {}), busy);
  const never = failure(third.result);
  assert.ok(never instanceof SourceUnavailable);
  assert.equal(never.last_read, null);
});
