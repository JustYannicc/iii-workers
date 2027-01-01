import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  departures,
  disruptions,
  fare,
  findStations,
  journeys,
} from "../src/contracts.ts";
import { swissTime } from "../src/disruptions.ts";
import { failure, run, success } from "./stand-in.ts";
import type { Sent } from "./stand-in.ts";

const station = (id: string, name: string, x: number, y: number) => ({
  coordinate: { type: "WGS84", x, y },
  distance: null,
  id,
  name,
});
const BERN = station("8507000", "Bern", 46.948831, 7.439129);
const BASEL = station("8500010", "Basel SBB", 47.547408, 7.589547);

const point = (
  where: ReturnType<typeof station>,
  times: Record<string, unknown>
) => ({
  arrival: null,
  delay: 0,
  departure: null,
  platform: "7",
  prognosis: { arrival: null, departure: null, platform: null },
  station: where,
  ...times,
});

const connection = {
  capacity1st: 1,
  capacity2nd: 3,
  duration: "00d00:56:00",
  from: point(BASEL, {
    departure: "2026-12-11T08:32:00+0100",
    platform: "32",
  }),
  products: ["IC 1"],
  sections: [
    {
      arrival: point(BERN, { arrival: "2026-12-11T09:28:00+0100" }),
      departure: point(BASEL, {
        departure: "2026-12-11T08:32:00+0100",
        platform: "32",
      }),
      journey: {
        category: "IC",
        number: "1",
        operator: "SBB",
        passList: [
          point(BASEL, { departure: "2026-12-11T08:32:00+0100" }),
          point(BERN, { arrival: "2026-12-11T09:28:00+0100" }),
        ],
        to: "Genève-Aéroport",
        trip: { date: "2026-12-11", id: ".ojp-91-1-D.1.TA.2384.j26" },
      },
      walk: null,
    },
  ],
  to: point(BERN, { arrival: "2026-12-11T09:28:00+0100", platform: "6" }),
  transfers: 0,
};

test("a departure board carries delays, changed platforms and occupancy", async () => {
  const { result, sent } = await run(
    call(departures, { limit: 2, modes: ["train"], station: "Bern" }),
    () => ({
      json: {
        station: BERN,
        stationboard: [
          {
            cancelled: false,
            capacity1st: 1,
            capacity2nd: 2,
            category: "IR",
            number: "15",
            operator: "SBB",
            stop: point(BERN, {
              delay: 4,
              departure: "2026-12-11T08:34:00+0100",
              platform: "7",
              prognosis: {
                departure: "2026-12-11T08:38:00+0100",
                platform: "9",
              },
            }),
            to: "Luzern",
            trip: { date: "2026-12-11", id: "trip-1" },
          },
        ],
      },
    })
  );
  const board = success(result);
  assert.equal(sent[0]?.url.pathname, "/v1/stationboard");
  assert.equal(sent[0]?.url.searchParams.get("station"), "Bern");
  assert.deepEqual(sent[0]?.url.searchParams.getAll("transportations[]"), [
    "train",
  ]);
  assert.equal(sent[0]?.headers["user-agent"], "test-client");
  const [first] = board.departures;
  assert.equal(first?.line.name, "IR 15");
  assert.equal(first?.line.direction, "Luzern");
  assert.equal(first?.at.departure, "2026-12-11T08:34:00+01:00");
  assert.equal(first?.at.expected_departure, "2026-12-11T08:38:00+01:00");
  assert.equal(first?.at.delay_minutes, 4);
  assert.equal(first?.at.expected_platform, "9");
  assert.equal(first?.occupancy_second, "medium");
  assert.equal(first?.at.cancelled, false);
});

test("a station id is sent as an id, and an unknown station is NotFound", async () => {
  const byId = await run(call(departures, { station: "8507000" }), () => ({
    json: { station: BERN, stationboard: [] },
  }));
  assert.equal(byId.sent[0]?.url.searchParams.get("id"), "8507000");
  const missing = await run(call(departures, { station: "Nowhere" }), () => ({
    json: { station: null, stationboard: [] },
  }));
  assert.equal((failure(missing.result) as { _tag: string })._tag, "NotFound");
});

test("journeys send via, time and arrive-by, and come back with every leg", async () => {
  const { result, sent } = await run(
    call(journeys, {
      arrive_by: true,
      at: "2026-12-11T09:30",
      from: "Basel SBB",
      to: "Bern",
      via: ["Olten"],
    }),
    () => ({ json: { connections: [connection], from: BASEL, to: BERN } })
  );
  const { journeys: found } = success(result);
  const query = sent[0]?.url.searchParams;
  assert.equal(query?.get("date"), "2026-12-11");
  assert.equal(query?.get("time"), "09:30");
  assert.equal(query?.get("isArrivalTime"), "1");
  assert.deepEqual(query?.getAll("via[]"), ["Olten"]);
  const [journey] = found;
  assert.equal(journey?.duration_seconds, 3360);
  assert.equal(journey?.occupancy_first, "low");
  assert.equal(journey?.occupancy_second, "high");
  assert.equal(journey?.legs[0]?.kind, "ride");
  assert.equal(journey?.legs[0]?.stops.length, 2);
  assert.deepEqual(journey?.legs[0]?.trip, {
    date: "2026-12-11",
    id: ".ojp-91-1-D.1.TA.2384.j26",
  });
});

test("a journey doesn't say that its train runs, since the planner never tells", async () => {
  const { result } = await run(
    call(journeys, { from: "Basel SBB", to: "Bern" }),
    () => ({ json: { connections: [connection], from: BASEL, to: BERN } })
  );
  const [journey] = success(result).journeys;
  const [leg] = journey?.legs ?? [];
  assert.deepEqual(
    [journey?.from, leg?.from, leg?.stops[0]].map((each) => each?.cancelled),
    [null, null, null]
  );
});

test("a fare prices the very connection that leaves at the given time", async () => {
  const { result, sent } = await run(
    call(fare, {
      departure: "2026-12-11T08:32:00+01:00",
      from: "Basel SBB",
      to: "Bern",
    }),
    (request) =>
      request.url.pathname === "/v1/fare"
        ? {
            json: {
              currency: "CHF",
              fares: {
                "1st": { full: 91, halfFare: 45.5 },
                "2nd": { full: 53, halfFare: 26.5 },
              },
              product: "Streckenbillett",
            },
          }
        : { json: { connections: [connection], from: BASEL, to: BERN } }
  );
  const priced = success(result);
  assert.equal(sent[0]?.url.searchParams.get("time"), "08:32");
  assert.equal(sent[1]?.method, "POST");
  assert.equal(sent[1]?.through, "web::fetch");
  assert.deepEqual(sent[1]?.body, connection);
  assert.deepEqual(priced.second, { full: 53, half_fare: 26.5 });
  assert.equal(priced.journey.legs[0]?.line?.name, "IC 1");
});

test("a fare is priced through web::send where web::fetch only reads", async () => {
  const { result, sent } = await run(
    call(fare, {
      departure: "2026-12-11T08:32:00+01:00",
      from: "Basel SBB",
      to: "Bern",
    }),
    (request) =>
      request.url.pathname === "/v1/fare"
        ? {
            json: {
              currency: "CHF",
              fares: { "2nd": { full: 53, halfFare: 26.5 } },
            },
          }
        : { json: { connections: [connection], from: BASEL, to: BERN } },
    {},
    { webOnlyReads: true }
  );
  assert.deepEqual(success(result).second, { full: 53, half_fare: 26.5 });
  assert.deepEqual(
    sent.map(({ method, through }) => [through, method]),
    [
      ["web::fetch", "GET"],
      ["web::send", "POST"],
    ]
  );
  assert.deepEqual(sent[1]?.body, connection);
});

test("a journey nobody can price is NotFound, not a refusal", async () => {
  const { result } = await run(
    call(fare, {
      departure: "2026-12-11T08:32:00+01:00",
      from: "Basel SBB",
      to: "Bern",
    }),
    (request) =>
      request.url.pathname === "/v1/fare"
        ? { json: { error: "no price" }, status: 404 }
        : { json: { connections: [connection], from: BASEL, to: BERN } }
  );
  const refused = failure(result);
  assert.equal(refused._tag, "NotFound");
  assert.equal("what" in refused ? refused.what : undefined, "fare");
});

test("disruptions ask SBB's dataset for what is current and mentions the line", async () => {
  const { result, sent } = await run(
    call(disruptions, { query: 'S12 "x"' }),
    () => ({
      json: {
        results: [
          {
            author: "SBB",
            description: "Interrupted train service.",
            enddatetime: "2026-12-11T17:17:00+00:00",
            link: "https://www.sbb.ch/en",
            published: "2026-12-11T13:25:33+00:00",
            startdatetime: "2026-12-11T14:17:00+00:00",
            title: "Interrupted service: Kölliken - Safenwil",
          },
        ],
        total_count: 1,
      },
    })
  );
  assert.equal(sent[0]?.url.host, "data.sbb.ch");
  assert.match(
    sent[0]?.url.searchParams.get("where") ?? "",
    /^enddatetime >= now\(hours=[12]\) and "S12 \\"x\\""$/u
  );
  assert.equal(
    success(result).disruptions?.[0]?.title,
    "Interrupted service: Kölliken - Safenwil"
  );
});

test("a notice's start and end are the Swiss clock's, which SBB calls UTC", () => {
  // Its text says "17.11.2026 16:11 - 16:45", and it was published at 15:44 UTC.
  assert.equal(
    swissTime("2026-11-17T16:11:00+00:00"),
    "2026-11-17T16:11:00+01:00"
  );
  assert.equal(
    swissTime("2026-07-01T08:00:00+00:00"),
    "2026-07-01T08:00:00+02:00"
  );
  // The clocks go back at three in the morning on 25 October 2026, and forward at two on 28 March 2027.
  assert.equal(
    swissTime("2026-10-25T01:30:00+00:00"),
    "2026-10-25T01:30:00+02:00"
  );
  assert.equal(
    swissTime("2027-03-28T03:30:00+00:00"),
    "2027-03-28T03:30:00+02:00"
  );
  assert.equal(
    swissTime("2026-11-17T16:11:00+01:00"),
    "2026-11-17T16:11:00+01:00"
  );
  assert.equal(swissTime(null), null);
});

/** SBB's list with its newest notice this many days old, and nothing in effect now. */
const quietFor = (days: number) => (request: Sent) => {
  const newest = request.url.searchParams.get("select") === "published";
  return {
    json: {
      results: newest
        ? [{ published: new Date(Date.now() - days * 86_400_000) }]
        : [],
      total_count: newest ? 1 : 0,
    },
  };
};

test("no disruption is an empty list only while SBB's list is kept up", async () => {
  const fresh = await run(call(disruptions, {}), quietFor(2));
  assert.deepEqual(success(fresh.result).disruptions, []);
  assert.equal(success(fresh.result).unknown, null);

  const old = await run(call(disruptions, { query: "S12" }), quietFor(45));
  const still = success(old.result);
  assert.equal(still.disruptions, null);
  const since = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeZone: "Europe/Zurich",
  }).format(Date.parse(still.newest_notice ?? ""));
  assert.match(still.unknown ?? "", /^I don't know/u);
  assert.ok((still.unknown ?? "").includes(`nothing new since ${since}`));
});

test("a list without any notice is not known to be up to date", async () => {
  const { result } = await run(call(disruptions, {}), () => ({
    json: { results: [], total_count: 0 },
  }));
  assert.equal(success(result).disruptions, null);
  assert.match(success(result).unknown ?? "", /holds no dated notice/u);
});

test("a busy service is SourceUnavailable, and failures are not cached", async () => {
  const once = call(departures, { station: "Bern" });
  const { result, sent } = await run(
    Effect.all([Effect.result(once), Effect.result(once)]),
    () => ({ status: 429, text: "slow down" })
  );
  const [first, second] = success(result);
  assert.ok(
    first._tag === "Failure" && first.failure._tag === "SourceUnavailable"
  );
  assert.ok(second._tag === "Failure");
  // Asked twice: the first refusal was not kept.
  assert.equal(sent.length, 2);
});

test("a fare's departure must carry its offset, so it means one minute in Switzerland", async () => {
  const { result, sent } = await run(
    call(fare, {
      departure: "2026-12-11T08:32",
      from: "Basel SBB",
      to: "Bern",
    }),
    () => ({ json: {} })
  );
  assert.equal(result._tag, "Failure");
  assert.equal(sent.length, 0);
});

/** A board that goes on for ever: a train at each of these minutes, or every minute after them. */
const boardOf = (minutesPast: readonly number[]) => (request: Sent) => {
  const at = request.url.searchParams.get("datetime") ?? "2026-12-11 08:00";
  const rides = minutesPast.flatMap((past) => {
    const each = `2026-12-11T08:${String(past).padStart(2, "0")}`;
    return each < at.replace(" ", "T")
      ? []
      : [
          {
            cancelled: false,
            category: "S",
            number: "1",
            stop: point(BERN, { departure: `${each}:00+0100` }),
            to: "Thun",
          },
        ];
  });
  return {
    json: {
      station: BERN,
      stationboard: rides.slice(
        0,
        Number(request.url.searchParams.get("limit"))
      ),
    },
  };
};

test("a board that goes on says from when, and nothing is missed by asking again from there", async () => {
  const board = boardOf([0, 1, 2, 2, 5]);
  const first = await run(
    call(departures, { at: "2026-12-11T08:00", limit: 3, station: "Bern" }),
    board
  );
  const page = success(first.result);
  assert.equal(page.departures.length, 3);
  assert.equal(page.more, true);
  assert.equal(page.next_at, "2026-12-11T08:02");

  const rest = await run(
    call(departures, {
      at: page.next_at ?? "",
      limit: 3,
      station: "Bern",
    }),
    board
  );
  const last = success(rest.result);
  assert.deepEqual(
    last.departures.map(({ at }) => at.departure?.slice(11, 16)),
    ["08:02", "08:02", "08:05"]
  );
  assert.equal(last.more, false);
  assert.equal(last.next_at, null);
});

test("a minute with more trains than asked for sends nobody in circles", async () => {
  const { result } = await run(
    call(departures, { at: "2026-12-11T08:00", limit: 2, station: "Bern" }),
    boardOf([0, 0, 0])
  );
  assert.equal(success(result).more, true);
  assert.equal(success(result).next_at, null);
});

const some = () => ({
  json: { connections: [connection], from: BASEL, to: BERN },
});

test("journeys name the pages before and after them, as far as the planner has any", async () => {
  const asked = { from: "Basel SBB", to: "Bern" };
  const [now, last, none] = await Promise.all([
    run(call(journeys, asked), some),
    run(call(journeys, { ...asked, page: 10 }), some),
    run(call(journeys, asked), () => ({
      json: { connections: [], from: BASEL, to: BERN },
    })),
  ]);
  const pages = [now, last, none].map(({ result }) => {
    const answer = success(result);
    return [answer.previous_page, answer.next_page];
  });
  assert.deepEqual(pages, [
    [-1, 1],
    [9, null],
    [null, null],
  ]);
});

const stops = (count: number) => () => ({
  json: {
    stations: Array.from({ length: count }, (_, index) =>
      station(String(8_500_000 + index), `Bahnhof ${index}`, 47, 8)
    ),
  },
});

test("stops say that there can be more, also when the service itself ends its list", async () => {
  const [few, cut, full] = await Promise.all([
    run(call(findStations, { query: "Bahnhof" }), stops(4)),
    run(call(findStations, { limit: 3, query: "Bahnhof" }), stops(4)),
    run(call(findStations, { limit: 20, query: "Bahnhof" }), stops(10)),
  ]);
  assert.deepEqual(
    [few, cut, full].map(({ result }) => success(result).more),
    [false, true, true]
  );
});

test("disruptions say how many there are, and can be read on", async () => {
  const { result, sent } = await run(
    call(disruptions, { limit: 1, offset: 1 }),
    () => ({
      json: {
        results: [{ published: new Date().toISOString(), title: "Second" }],
        total_count: 12,
      },
    })
  );
  assert.equal(success(result).total, 12);
  assert.equal(success(result).disruptions?.length, 1);
  assert.equal(sent[0]?.url.searchParams.get("offset"), "1");
});
