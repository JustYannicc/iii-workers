// Every value in the lines a person approves is written out whole.
import assert from "node:assert/strict";

import { saidRaw } from "person-approval/testing";
import { test } from "vitest";

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "anki::sync::full-download": [
        {
          discards_now: {
            cards: 1,
            config: 0,
            deck_config: 0,
            decks: 0,
            graves: 0,
            notes: 0,
            notetypes: 2,
            revlog: 0,
            tags: 0,
          },
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
