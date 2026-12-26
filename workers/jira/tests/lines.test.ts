// What the person asked about a call reads: every field of every function that asks shows in its
// line, and nothing a function does not take gets past it.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { unshownFields } from "atlassian/testing";
import { Schema } from "effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import { byHand, examples, joined } from "./examples.ts";

test("every field a generated function takes shows in the line the person reads", () => {
  assert.deepEqual(unshownFields(functions, examples), []);
});

test("every field a function written by hand takes shows in the line too", () => {
  const all = Object.entries(BY_HAND);
  assert.deepEqual(
    unshownFields(
      {
        contracts: all.map(([, { asked }]) => asked.contract),
        lineOf: (id: string, given: Given) =>
          all.find(([key]) => id === `jira::${key}`)?.[1].asked.shown(given),
        marks: Object.fromEntries(all.map(([key, { mark }]) => [key, mark])),
      },
      byHand
    ),
    []
  );
});

const isGiven = Schema.is(Schema.Record(Schema.String, Schema.Json));
/** The line of one of the examples with something else in it. */
const lineWith = (
  key: "api::register-dynamic-webhooks" | "api::update-project-email",
  changed: Readonly<Record<string, Given>>
) => {
  const call: Given = examples[key].call;
  const parts = Object.entries(changed).map(([part, fields]) => {
    const now = call[part];
    return [part, joined(isGiven(now) ? now : {}, fields)] as const;
  });
  return (
    functions.lineOf(`jira::${key}`, joined(call, Object.fromEntries(parts))) ??
    ""
  );
};
const webhookTo = (url: string) =>
  lineWith("api::register-dynamic-webhooks", { body: { url } });
/** Whether a webhook to that host may be asked for, by how long its path is. */
const askedTo = (host: string) =>
  Array.from(
    { length: 240 },
    (_, length) =>
      !webhookTo(`https://${host}/${"h".repeat(length)}`).includes("refused")
  );

test("where Jira's events and a project's answers go is said with what is odd about it", () => {
  assert.match(
    webhookTo("https://ex\u0430mple.com/h"),
    /the outside address "https:\/\/ex\u0430mple\.com\/h" \(CYRILLIC \u0430\)/u
  );
  assert.match(
    lineWith("api::update-project-email", {
      body: { emailAddress: "bo@ex\u0430mple.com" },
      names: { now: "ada@ex\u00E4mple.com" },
    }),
    / from "bo@ex\u0430mple\.com" \(CYRILLIC \u0430\) instead of "ada@ex\u00E4mple\.com" \(with \u00E4\);/u
  );
  assert.match(
    lineWith("api::update-project-email", { body: { emailAddress: "" } }),
    / from Jira's default address instead of "jira@example\.com";/u
  );
});

test("a letter such as \u00FC refuses no webhook a plain one would not", () => {
  const plain = askedTo("example.com");
  assert.deepEqual(askedTo("ex\u00E4mple.com"), plain);
  assert.equal(plain.includes(false), true);
});
