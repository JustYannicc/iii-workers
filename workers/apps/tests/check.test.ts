import assert from "node:assert/strict";

import { test } from "vitest";

import { namedFunctions, problemsOf } from "../src/automations/check.ts";
import type { Facts } from "../src/automations/check.ts";
import type { Definition, Step } from "../src/automations/definition.ts";

const facts: Facts = new Map([
  [
    "mail::on-received",
    {
      gives: { properties: { id: {}, place: {} } },
      needs: [],
      private: true,
      takes: ["id", "place"],
    },
  ],
  [
    "mail::read",
    {
      gives: {
        $defs: {
          Person: { anyOf: [{ properties: { name: {} } }, { type: "null" }] },
        },
        properties: {
          free: {},
          from: { $ref: "#/$defs/Person" },
          id: {},
          labels: { items: { properties: { word: {} } }, type: "array" },
        },
      },
      needs: ["id"],
      private: false,
      takes: ["account", "id"],
    },
  ],
  ["any::thing", { needs: [], private: false }],
]);
const read: Step = {
  function: "mail::read",
  id: "mail",
  kind: "call",
  title: "Read it",
  with: { id: "{{event.id}}" },
};
const ARRIVED: Definition["trigger"] = {
  event: "mail::on-received",
  kind: "event",
  where: { place: "inbox" },
};
const definition = (
  steps: readonly Step[],
  trigger: Definition["trigger"] = ARRIVED
): Definition => ({
  description: "",
  name: "Test",
  steps,
  trigger,
});
const only = (steps: readonly Step[], trigger?: Definition["trigger"]) => {
  const found = problemsOf(definition(steps, trigger), facts);
  assert.equal(found.length, 1, found.join("\n"));
  return found[0] ?? "";
};

test("a good definition has no problems, and names what it calls", () => {
  assert.deepEqual(problemsOf(definition([read]), facts), []);
  assert.deepEqual(
    namedFunctions(definition([read, { ...read, id: "again" }])),
    ["mail::on-received", "mail::read"]
  );
});

test("a function that is not there, an event as a step, and a function as the event", () => {
  assert.match(
    only([{ ...read, function: "mail::reed" }]),
    /not on this engine/u
  );
  assert.match(
    only([{ ...read, function: "mail::on-received" }]),
    /only its own worker/u
  );
  assert.match(
    only([read], { event: "any::thing", kind: "event" }),
    /not an event/u
  );
  assert.match(
    only([read], { event: "mail::on-gone", kind: "event" }),
    /not on this engine/u
  );
});

test("arguments that are missing or unknown, and event fields that do not exist", () => {
  assert.match(only([{ ...read, with: {} }]), /also needs id/u);
  assert.match(
    only([{ ...read, with: { id: "1", to: "x" } }]),
    /takes no to\. It takes account, id/u
  );
  assert.match(
    only([read], {
      event: "mail::on-received",
      kind: "event",
      where: { folder: "inbox" },
    }),
    /has no field folder/u
  );
});

test("a name used before it is known, twice, or taken by the event", () => {
  const later: Step = { ...read, id: "early", with: { id: "{{mail.id}}" } };
  assert.match(only([later, read]), /nothing before it is called mail/u);
  assert.match(only([read, read]), /used twice/u);
  assert.match(only([{ ...read, id: "event" }]), /another id/u);
});

test("an item is known inside its list only, a choice's results after it", () => {
  const each: Step = {
    as: "item",
    id: "all",
    kind: "each",
    list: "{{event.id}}",
    steps: [{ ...read, id: "inner", with: { id: "{{item.id}}" } }],
    title: "All",
  };
  assert.deepEqual(problemsOf(definition([each]), facts), []);
  assert.match(
    only([each, { ...read, with: { id: "{{item.id}}" } }]),
    /called item/u
  );
  assert.match(
    only([each, { ...read, with: { id: "{{inner.id}}" } }]),
    /called inner/u
  );
  const choice: Step = {
    id: "choice",
    kind: "if",
    title: "Which?",
    when: { all: [{ is: "{{nobody.x}}", value: "{{event.id}}" }] },
    yes: [read],
  };
  assert.match(only([choice]), /called nobody/u);
  assert.deepEqual(
    problemsOf(
      definition([
        { ...choice, when: { exists: true, value: "{{event.id}}" } },
        { ...read, id: "after", with: { id: "{{mail.id}}" } },
      ]),
      facts
    ),
    []
  );
});

const say = (text: string): Step => ({
  function: "any::thing",
  id: "say",
  kind: "call",
  title: "Say it",
  with: { text },
});

test("a field the schemas rule out is named with what there is instead", () => {
  assert.match(
    only([read, say("{{mail.sender}}")]),
    /no sender there\. It has free, from, id, labels/u
  );
  assert.match(only([say("{{event.subject}}")]), /no subject there/u);
  assert.match(only([read, say("{{mail.from.mail}}")]), /It has name/u);
  assert.match(
    only([say("{{event.scheduled_time}}")], {
      at: "0 9 * * *",
      kind: "schedule",
      timezone: "UTC",
    }),
    /It has clock, date, dayEnds, dayStarts/u
  );
});

test("a field the schemas allow, or say nothing about, or that may be missing, passes", () => {
  for (const text of [
    "{{mail.from.name}}",
    "{{mail.labels.0.word}}",
    "{{mail.free.any.thing}}",
    "{{mail.sender?}}",
  ]) {
    assert.deepEqual(problemsOf(definition([read, say(text)]), facts), []);
  }
});

const collect = (text: string): Step => ({
  as: "label",
  id: "words",
  kind: "collect",
  list: "{{mail.labels}}",
  text,
  title: "Write them down",
});

test("a list's items are checked by what the list holds", () => {
  assert.deepEqual(
    problemsOf(
      definition([read, collect("{{label.word}}"), say("{{words.text}}")]),
      facts
    ),
    []
  );
  assert.match(only([read, collect("{{label.name}}")]), /It has word/u);
  assert.match(
    only([read, collect("{{label.word}}"), say("{{words.lines}}")]),
    /It has count, text/u
  );
});
