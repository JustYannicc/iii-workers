// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("every write refuses a field it does not take, by its name", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "media::captions": { link: "https://example.com/talk" },
        "media::details": { link: "https://example.com/talk" },
        "media::download": { link: "https://example.com/talk", what: "audio" },
        "media::transcript": { file: { bucket: "media", key: "talk.mp3" } },
      },
      exported: Object.values(contracts),
    }),
    []
  );
});
