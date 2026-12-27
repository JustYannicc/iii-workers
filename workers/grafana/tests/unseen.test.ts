// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { lineSaid, saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { describeCreateTokenLive } from "../src/describing.ts";

const lineOf = (name: string) =>
  lineSaid(describeCreateTokenLive, { name, serviceAccount: 4 });

test("two names of a token that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "grafana::api::get-through": [
        {
          datasourceName: "Platform",
          path: "/api/datasources/uid/pg/health",
          query: {
            q: "a",
          },
        },
      ],
      "grafana::api::send": [
        {
          account: "ops",
          fields: {
            parentUid: "f2",
          },
          method: "POST",
          now: {
            folder: "Platform",
            "new parent": "Below",
            "old parent": "Above",
          },
          path: "/api/folders/f1/move",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
