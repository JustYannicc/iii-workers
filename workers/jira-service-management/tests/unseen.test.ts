// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { byHand, examples } from "./examples.ts";

const lineOf = (organization: string) =>
  functions.lineOf("jira-service-management::api::delete-organization", {
    names: { organization },
    organizationId: 5,
  }) ?? "";

test("two names of an organization that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: Object.fromEntries(
      Object.entries({ ...examples, ...byHand }).map(([key, example]) => [
        `jira-service-management::${key}`,
        [example].flat().map(({ call }) => call),
      ])
    ),
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual(
    { problems, untried },
    {
      problems: [],
      // The line of a call to a function that is there no more: it names nothing.
      untried: ["jira-service-management::refused"],
    }
  );
});
