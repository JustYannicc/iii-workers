// Every value in the lines a person approves is written out whole.
import assert from "node:assert/strict";

import { saidRaw } from "person-approval/testing";
import { test } from "vitest";

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "watching::history::forget": [
        {
          id: "play-1",
          started_at_now: "2026-12-11T20:15:00Z",
          title_now: "Another Film",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
