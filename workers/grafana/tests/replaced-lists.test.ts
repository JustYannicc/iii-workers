// A field that holds a list takes the place of all that was there: the person reads what falls out, and
// nothing changes when Grafana has another list by then.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import { apiSend, describeApiSend } from "../src/contracts.ts";
import { allowed, lineOf } from "./gate.ts";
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
    /NO LONGER \{"weekdays":\["sunday"\]\}\. Policies hold/u
  );
});

test("a list that is replaced has to be given, whole and as a list", async () => {
  const without = tagged(["v2"], "");
  assert.match(
    await lineOf(describeApiSend, without),
    /^This will be refused: give now\["its tags"\]: its tags as Grafana has it now, a list as JSON/u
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
