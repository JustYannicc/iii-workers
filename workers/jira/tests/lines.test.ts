// What the person asked about a call reads: every field of every function that asks shows in its
// line, and nothing a function does not take gets past it.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { unshownFields } from "atlassian/testing";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { BY_HAND } from "../src/by-hand.ts";
import { byHand, examples } from "./examples.ts";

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

test("the address Jira's events go to is said with what is odd about it", () => {
  const { call } = examples["api::register-dynamic-webhooks"];
  assert.match(
    functions.lineOf("jira::api::register-dynamic-webhooks", {
      ...call,
      body: { ...call.body, url: "https://ex\u0430mple.com/h" },
    }) ?? "",
    /the outside address "https:\/\/ex\u0430mple\.com\/h" \(CYRILLIC \u0430\)/u
  );
});
