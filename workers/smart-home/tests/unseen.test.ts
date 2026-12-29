// Every value in the lines a person approves is written out whole.
import assert from "node:assert/strict";

import { saidRaw } from "person-approval/testing";
import { test } from "vitest";

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "smart-home::appliances::start": [
        {
          appliance: "home-assistant:switch.oven",
          programme: "Bread",
        },
      ],
    },
    held: {
      "smart-home::actions::call-sensitive words":
        "the call is refused unless they are the words home itself has for it",
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
