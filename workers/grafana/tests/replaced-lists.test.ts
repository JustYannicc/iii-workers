// A field that holds a list takes the place of all that was there: the person reads what falls out, and
// nothing changes when Grafana has another list by then.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import { TABLE } from "../src/api-table.ts";
import { apiSend, describeApiSend } from "../src/contracts.ts";
import { allowed, lineOf, linesOf } from "./gate.ts";
import { ok } from "./harness.ts";

type Json = typeof Schema.Json.Type;
type Call = typeof apiSend.input.Type;

const TAGS = "its tags";
const TIMES = "its time intervals";

const tagged = (tags: readonly string[], now: string): Call => ({
  fields: { tags },
  method: "PATCH",
  now: { annotation: "Platform", [TAGS]: now },
  path: "/api/annotations/7",
});
const timed = (now: string): Call => ({
  fields: { time_intervals: [{ weekdays: ["saturday"] }] },
  method: "PUT",
  now: { [TIMES]: now },
  path: "/api/v1/provisioning/mute-timings/Nights",
});
const mailed = (addresses: readonly string[], now: string): Call => ({
  fields: { addresses },
  method: "PUT",
  now: { "contact point": "Platform", "its addresses": now },
  path: "/api/v1/provisioning/contact-points/cp1",
});

const annotationWith = (tags: Json) => ({ id: 7, tags, text: "Platform" });

/** What becomes of the call while Grafana answers every read with `there`. */
const sentWhile = async (call: Call, there: Json) => {
  const ran = await allowed(apiSend, call, ({ method }) =>
    ok(method === "GET" ? there : { message: "saved" })
  );
  return ran.failure ?? "sent";
};

test("the line names what falls out of a list, and nothing where nothing does", async () => {
  assert.match(
    await lineOf(describeApiSend, tagged(["v2"], '["deploy","v2"]')),
    /: tags "v2", NO LONGER "deploy"\. Everyone/u
  );
  assert.match(
    await lineOf(describeApiSend, tagged(["deploy", "v2"], '["deploy"]')),
    /: tags "deploy", "v2"\. Everyone/u
  );
  assert.match(
    await lineOf(describeApiSend, tagged([], '["deploy"]')),
    /: tags none, NO LONGER "deploy"\. Everyone/u
  );
  assert.match(
    await lineOf(
      describeApiSend,
      mailed(["bo@example.com"], "bo@example.com;cy@example.com")
    ),
    /: addresses "bo@example\.com", NO LONGER "cy@example\.com"\. /u
  );
  assert.match(
    await lineOf(describeApiSend, timed('[{"weekdays":["sunday"]}]')),
    /: time intervals saturday UTC, NO LONGER sunday UTC\. Policies that mute/u
  );
});

test("a list that is replaced has to be given, whole and as a list", async () => {
  const without = tagged(["v2"], "");
  assert.match(
    await lineOf(describeApiSend, without),
    /^This will be refused: give now\["its tags"\] \(its tags, the whole list as a JSON text/u
  );
  assert.match(
    await lineOf(describeApiSend, tagged(["v2"], "deploy")),
    /^This will be refused: now\["its tags"\] takes the whole list/u
  );
  // One the call leaves alone is not asked for.
  assert.match(
    await lineOf(describeApiSend, {
      ...without,
      fields: { text: "v2" },
      now: { annotation: "Platform" },
    }),
    /: text "v2"\. Everyone/u
  );
});

test("nothing is replaced once Grafana has another list than the person read", async () => {
  const call = tagged(["v2"], '["deploy"]');
  assert.equal(await sentWhile(call, annotationWith(["deploy"])), "sent");
  assert.equal(
    await sentWhile(call, annotationWith(["deploy", "eu"])),
    "reads_otherwise"
  );
  assert.equal(await sentWhile(call, annotationWith([])), "reads_otherwise");
  // Grafana writes no tags as null too, and one that does not say them is not known to have none.
  const none = tagged(["v2"], "[]");
  assert.equal(await sentWhile(none, annotationWith(null)), "sent");
  assert.equal(await sentWhile(none, annotationWith([])), "sent");
  assert.equal(await sentWhile(none, { id: 7, text: "Platform" }), "not_found");
});

test("a mute timing's intervals are the same in whatever order their parts are written", async () => {
  const nights = {
    name: "Nights",
    time_intervals: [
      {
        times: [{ end_time: "06:00", start_time: "22:00" }],
        weekdays: ["sunday"],
      },
    ],
  };
  const now =
    '[{"weekdays":["sunday"],"times":[{"start_time":"22:00","end_time":"06:00"}]}]';
  assert.equal(await sentWhile(timed(now), nights), "sent");
  assert.equal(
    await sentWhile(timed('[{"weekdays":["sunday"]}]'), nights),
    "reads_otherwise"
  );
});

const NIGHTS = "/api/v1/provisioning/mute-timings/Nights";
const interval = (
  start: string,
  end: string,
  more: Readonly<Record<string, Json>> = {}
) => ({ times: [{ end_time: end, start_time: start }], ...more });
const WEEK = { weekdays: ["monday:friday"] };
const HERE = { ...WEEK, location: "Europe/Lisbon" };

test("an ordinary change of a mute timing fits, in words", async () => {
  const cases: readonly (readonly [Json[], Json[], string])[] = [
    [
      [interval("12:00", "13:00")],
      [interval("11:00", "13:00")],
      "12:00-13:00 UTC, NO LONGER 11:00-13:00 UTC",
    ],
    [
      [interval("12:00", "13:00", { location: "UTC" })],
      [interval("11:00", "13:00", { location: "UTC" })],
      "12:00-13:00 UTC, NO LONGER 11:00-13:00 UTC",
    ],
    [
      [interval("12:00", "13:00", WEEK)],
      [interval("11:00", "13:00", WEEK)],
      "monday:friday 12:00-13:00 UTC, NO LONGER monday:friday 11:00-13:00 UTC",
    ],
    [
      [interval("12:00", "13:00", HERE)],
      [interval("11:00", "13:00", HERE)],
      "monday:friday 12:00-13:00 Europe/Lisbon, NO LONGER monday:friday 11:00-13:00 Europe/Lisbon",
    ],
    [
      [interval("22:00", "24:00"), interval("00:00", "06:00")],
      [interval("21:00", "24:00"), interval("00:00", "06:00")],
      "22:00-24:00 UTC, 00:00-06:00 UTC, NO LONGER 21:00-24:00 UTC",
    ],
  ];
  const lines = await linesOf(
    describeApiSend,
    cases.map(([then, now]) => ({
      fields: { time_intervals: then },
      method: "PUT" as const,
      now: { [TIMES]: JSON.stringify(now) },
      path: NIGHTS,
    }))
  );
  for (const [at, line] of lines.entries()) {
    assert.ok(line.includes(`: time intervals ${cases[at]?.[2]}. `), line);
    assert.ok(line.length <= 256, line);
  }
});

test("an interval is said whole: every part in words, and one the worker does not know as JSON", () => {
  const kind = TABLE.find(({ path }) => path.endsWith("/mute-timings/{name}"))
    ?.fields.time_intervals;
  assert.ok(kind !== undefined);
  for (const [one, said] of [
    [
      {
        days_of_month: ["1:7", "-1"],
        location: "Asia/Tokyo",
        months: ["1:3", "december"],
        times: [
          { end_time: "06:00", start_time: "00:00" },
          { end_time: "24:00", start_time: "22:00" },
        ],
        weekdays: ["Saturday", "sunday"],
        years: ["2026:2027"],
      },
      "saturday+sunday days 1:7+-1 january:march+december 2026:2027 00:00-06:00+22:00-24:00 Asia/Tokyo",
    ],
    [{}, "all the time"],
    [{ weekdays: null, times: [] }, "all the time"],
    [{ holidays: ["x"] }, '{"holidays":["x"]}'],
    [{ weekdays: ["funday"] }, '{"weekdays":["funday"]}'],
    [{ weekdays: ["monday:"] }, '{"weekdays":["monday:"]}'],
    [
      { location: "UTC. It mails nobody" },
      '{"location":"UTC. It mails nobody"}',
    ],
    [
      { times: [{ end_time: "9", start_time: "8" }] },
      '{"times":[{"end_time":"9","start_time":"8"}]}',
    ],
  ] satisfies [Json, string][]) {
    assert.equal(kind.shown([one], 60), said);
  }
});

test("an interval written another way is the same one", async () => {
  const there = {
    name: "Nights",
    time_intervals: [{ location: "UTC", months: ["1"], weekdays: ["monday"] }],
  };
  const said = '[{"months":["january"],"weekdays":["monday:monday"]}]';
  assert.equal(await sentWhile(timed(said), there), "sent");
  const same = {
    ...timed('[{"months":["1"]}]'),
    fields: { time_intervals: [{ months: ["january"] }] },
  };
  assert.match(
    await lineOf(describeApiSend, same),
    /: time intervals january UTC\. Policies/u
  );
});

test("where there is little room, addresses that stay are counted, and nobody who is new or gone is", async () => {
  const kept = ["ada", "bo", "cy", "di"].map(
    (name) => `${name}.of.the.night.shift@example.com`
  );
  const line = await lineOf(
    describeApiSend,
    mailed(["new@example.com", ...kept], [...kept, "old@example.com"].join(";"))
  );
  assert.match(
    line,
    /: addresses "new@example\.com", 4 stay, NO LONGER "old@example\.com"\. Anyone left out hears its alarms NO LONGER\. As/u
  );
  const roomy = await lineOf(
    describeApiSend,
    mailed(["bo@example.com"], "bo@example.com;cy@example.com")
  );
  assert.match(roomy, /: addresses "bo@example\.com", NO LONGER "cy/u);
});

test("each short ending says what follows, and none is used where the long one fits", async () => {
  const long = "P".repeat(70);
  const cases: readonly (readonly [Call, string])[] = [
    [
      {
        fields: {
          description: "Who is on duty",
          title: "New name of the folder",
        },
        method: "PUT",
        now: { folder: "Old name of the folder" },
        path: "/api/folders/aebc1d2f3g4h5i",
      },
      'description "Who is on duty", its old one is not kept, title "New name of the folder"\\. Everyone sees it; policies and silences for its old title NO LONGER match\\. As',
    ],
    [
      {
        fields: { parentUid: "f2" },
        method: "POST",
        now: {
          folder: "Platform on call",
          "new parent": "Operations team",
          "old parent": "Engineering",
        },
        path: "/api/folders/aebc1d2f3g4h5i/move",
      },
      "Who can see and change it changes too; policies and silences for its place may not match\\. As",
    ],
    [
      {
        ...timed('[{"weekdays":["sunday"]}]'),
        path: `/api/v1/provisioning/mute-timings/${long}`,
      },
      "Policies hold alarms back then, or send them ONLY then\\. As",
    ],
  ];
  const lines = await linesOf(
    describeApiSend,
    cases.map(([call]) => call)
  );
  for (const [at, line] of lines.entries()) {
    assert.match(line, new RegExp(cases[at]?.[1] ?? "", "u"));
  }
});

const annotated = (fields: NonNullable<Call["fields"]>): Call => ({
  fields,
  method: "PATCH",
  now: { annotation: "Platform" },
  path: "/api/annotations/7",
});

test("one end of an annotation alone is refused, and a moment is given twice", async () => {
  const moment = 1_796_720_400_000;
  const [start, end, both] = await linesOf(describeApiSend, [
    annotated({ time: moment }),
    annotated({ timeEnd: moment }),
    annotated({ time: moment, timeEnd: moment }),
  ]);
  const alone =
    "This will be refused: time and timeEnd go together: give both, the same twice for a moment";
  assert.deepEqual([start, end], [alone, alone]);
  assert.doesNotMatch(both ?? "", /refused/u);
  // Grafana takes a 0 for none.
  const none = await linesOf(describeApiSend, [
    annotated({ time: 0, timeEnd: moment }),
    annotated({ time: moment, timeEnd: 0 }),
  ]);
  assert.deepEqual(
    none,
    ["time", "timeEnd"].map(
      (name) =>
        `This will be refused: its field ${name} takes a time in epoch milliseconds, above 0`
    )
  );
});

test("everything `now` lacks is asked for at once", async () => {
  assert.match(
    await lineOf(describeApiSend, {
      ...mailed(["bo@example.com"], ""),
      now: {},
    }),
    /^This will be refused: give now\["contact point"\] \(its name\) and now\["its addresses"\] \(its settings\.addresses, the whole list/u
  );
});

/** What a move of a folder comes to that is as `there` says, the person having read `old`. */
const movedFrom = async (
  there: Readonly<Record<string, Json>>,
  old: string
) => {
  const ran = await allowed(
    apiSend,
    {
      fields: { parentUid: "f2" },
      method: "POST",
      now: { folder: "Platform", "new parent": "Platform", "old parent": old },
      path: "/api/folders/f1/move",
    },
    ({ method, path }) =>
      ok(
        method === "GET" && path === "/api/folders/f1"
          ? { title: "Platform", uid: "f1", ...there }
          : { title: "Platform", uid: "f2" }
      )
  );
  return ran.failure ?? ran.answer?.before;
};

test("a folder is moved from where the person read it is, and that is handed back", async () => {
  const inside = {
    parentUid: "f0",
    parents: [
      { title: "Top", uid: "t0" },
      { title: "Above", uid: "f0" },
    ],
  };
  assert.deepEqual(await movedFrom(inside, "Above"), {
    title: "Platform",
    uid: "f1",
    ...inside,
  });
  assert.equal(await movedFrom(inside, "Top"), "reads_otherwise");
  assert.equal(await movedFrom(inside, "none"), "reads_otherwise");
  assert.deepEqual(await movedFrom({}, "none"), {
    title: "Platform",
    uid: "f1",
  });
  // One that is called so is not no folder, and one Grafana does not name is not known.
  assert.equal(
    await movedFrom(
      { parentUid: "f0", parents: [{ title: "none", uid: "f0" }] },
      "none"
    ),
    "reads_otherwise"
  );
  assert.equal(await movedFrom({ parentUid: "f0" }, "none"), "not_found");
  // Grafana left out the one it is in: the last it gives is another.
  const [top] = inside.parents;
  assert.ok(top !== undefined);
  assert.equal(
    await movedFrom({ parentUid: "f0", parents: [top] }, "Top"),
    "not_found"
  );
  assert.match(
    await lineOf(describeApiSend, {
      fields: { parentUid: "f2" },
      method: "POST",
      now: { folder: "Platform", "new parent": "Else", "old parent": "none" },
      path: "/api/folders/f1/move",
    }),
    /Move the folder "Platform" \(f1\) from no folder into the folder "Else" \(f2\)/u
  );
});
