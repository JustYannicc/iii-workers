// Every value in the lines a person approves is written out whole.
import assert from "node:assert/strict";

import { saidRaw } from "person-approval/testing";
import { test } from "vitest";

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "photos::albums::add": [
        {
          album_id: "google-photos:google-photos:personal:a1",
          album_title: "Trip",
          photos: [
            {
              filename: "a.jpg",
              id: "google-photos:google-photos:personal:p1",
            },
          ],
        },
      ],
      "photos::albums::remove": [
        {
          album_id: "google-photos:google-photos:personal:a1",
          album_title: "Trip",
          photos: [
            {
              filename: "a.jpg",
              id: "google-photos:google-photos:personal:p1",
            },
          ],
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
