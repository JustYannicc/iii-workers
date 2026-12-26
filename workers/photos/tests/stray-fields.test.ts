// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no library.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "photos::add": {
          file: {
            base64: "aGk=",
            content_type: "image/jpeg",
          },
          filename: "a.jpg",
        },
        "photos::albums::add": {
          album_id: "family:google-photos:-:a1",
          album_title: "Trip",
          photos: [
            {
              filename: "a.jpg",
              id: "family:google-photos:-:i1",
            },
          ],
        },
        "photos::albums::create": {
          title: "Trip",
        },
        "photos::albums::remove": {
          album_id: "family:google-photos:-:a1",
          album_title: "Trip",
          photos: [
            {
              filename: "a.jpg",
              id: "family:google-photos:-:i1",
            },
          ],
        },
      },
      exported: Object.values(contracts),
    }),
    []
  );
});
