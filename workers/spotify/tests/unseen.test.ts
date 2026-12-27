// Every value in the lines a person approves is written out whole.
import assert from "node:assert/strict";

import { saidRaw } from "person-approval/testing";
import { test } from "vitest";

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "spotify::library::remove": [
        {
          account: "work",
          items: [
            {
              name_now: "Airbag",
              uri: "spotify:track:t1",
            },
          ],
        },
      ],
      "spotify::playlist-items::replace": [
        {
          id: "p1",
          items_now: 12,
          name_now: "Home",
          snapshot_id: "snap1",
          uris: ["spotify:track:t1"],
        },
      ],
      "spotify::playlists::set-access": [
        {
          access: "collaborative",
          access_now: "public",
          account: "work",
          id: "37i9dQZF1DXcBWIGoYBM5M",
          name_now: "Home",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
