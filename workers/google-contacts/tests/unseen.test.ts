// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { describeDeleteGroup } from "../src/contracts.ts";
import { lineOf as said } from "./approvals.ts";

const lineOf = async (name: string) =>
  await said(describeDeleteGroup, {
    member_count: 12,
    name,
    resource_name: "contactGroups/a1",
  });

test("two names of a group that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "google-contacts::groups::delete": [
        {
          delete_contacts: true,
          member_count: 1,
          members: ["people/c2"],
          name: "Friends",
          resource_name: "contactGroups/a1",
        },
      ],
      "google-contacts::other-contacts::delete": [
        {
          account: "work",
          resource_names: ["otherContacts/c1"],
        },
      ],
      "google-contacts::people::delete": [
        {
          name: "Ada",
          resource_name: "people/c1",
        },
      ],
      "google-contacts::people::delete-many": [
        {
          account: "work",
          contacts: [
            {
              known_by: "ada@example.com",
              name: "Ada",
              resource_name: "people/c1",
            },
            { known_by: null, name: "Bo", resource_name: "people/c2" },
          ],
        },
      ],
      "google-contacts::people::merge": [
        {
          names: ["Ada", "Ada L"],
          resource_names: ["people/c1", "people/c2"],
        },
      ],
      "google-contacts::photos::delete": [
        {
          account: "work",
          name: "Ada",
          resource_name: "people/c1",
        },
      ],
      "google-contacts::photos::replace": [
        {
          name: "Ada",
          photo: "iVBORw0KGgph",
          resource_name: "people/c7",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
