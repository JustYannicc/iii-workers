// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { byHand, examples } from "./examples.ts";

const lineOf = (label: string) =>
  functions.lineOf("jira::api::edit-issue", {
    body: { fields: { labels: [label] } },
    issueIdOrKey: "PROJ-1",
    names: { dropped: [], issue: "Fix the roof" },
    notifyUsers: true,
  }) ?? "";

test("two names of a label that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: Object.fromEntries(
      Object.entries({ ...examples, ...byHand }).map(([key, example]) => [
        `jira::${key}`,
        [example].flat().map(({ call }) => call),
      ])
    ),
    held: {
      "jira::api::create-or-update-remote-issue-link body.object.summary":
        "what the web page is about: its title stands beside it",
      "jira::api::update-remote-issue-link body.object.summary":
        "what the web page is about: its title stands beside it",
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual(
    { problems, untried },
    {
      problems: [],
      // The line of a call to a function that is there no more: it names nothing.
      untried: ["jira::refused"],
    }
  );
});
