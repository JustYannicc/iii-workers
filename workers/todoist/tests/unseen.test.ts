// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { lineSaid, saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { describeDeleteLabelLive } from "../src/label-changes.ts";

const lineOf = (name_now: string) =>
  lineSaid(describeDeleteLabelLive, { id: "2147509004", name_now });

test("two names of a label that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "todoist::tasks::move-shared": [
        {
          id: "t1",
          project_name: "Original",
          section_id: "s1",
          title: "Write",
          to_name: "Later",
          to_project_name: "Next",
          visibility_now: "restricted",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
