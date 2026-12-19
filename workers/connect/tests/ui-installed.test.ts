// What the Connections page says about every installed worker: those that need something, by name,
// each need in plain words, and how many need nothing.
import assert from "node:assert/strict";

import { test } from "vitest";

import { installedOf } from "../ui/src/installed.ts";

test("every installed worker that needs something is named with each need in words, and the rest are counted", () => {
  assert.deepEqual(
    installedOf([
      { needs: [], worker: "reader" },
      { needs: ["account", "sign_in_by_hand"], worker: "migros" },
      {
        needs: [
          { key: { setting: "managementKey" } },
          { key: { env: "HISTORY_KEY", why: "made on the machine" } },
        ],
        worker: "gateway",
      },
      { needs: [], worker: "rules" },
    ]),
    {
      needing: [
        {
          needs: [
            "A key in its own settings",
            "A key set on the machine it runs on",
          ],
          worker: "gateway",
        },
        {
          needs: [
            "An account connected here",
            "A sign-in you finish by hand in iii's Browser",
          ],
          worker: "migros",
        },
      ],
      nothing: 2,
    }
  );
});

test("no internal name reaches the page: neither a setting's nor a variable's", () => {
  const said = JSON.stringify(
    installedOf([
      {
        needs: [
          { key: { setting: "managementKey" } },
          { key: { env: "HISTORY_KEY", why: "made on the machine" } },
        ],
        worker: "gateway",
      },
    ])
  );
  assert.doesNotMatch(said, /managementKey|HISTORY_KEY/u);
});

test("a worker whose service has a row above is that row, and is not listed again among every installed worker", () => {
  assert.deepEqual(
    installedOf(
      [
        { needs: ["account"], worker: "chat-bridge" },
        { needs: ["account"], worker: "migros" },
        { needs: [], worker: "reader" },
      ],
      new Set(["chat-bridge"])
    ),
    {
      needing: [{ needs: ["An account connected here"], worker: "migros" }],
      nothing: 1,
    }
  );
});
