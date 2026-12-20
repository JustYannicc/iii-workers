// What the Connections page says about every installed worker: those that need something, by name,
// each need in plain words, and how many need nothing.
import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import {
  installedOf,
  KEY_IN_ITS_SETTINGS,
  KEY_ON_ITS_MACHINE,
  NO_SIGN_IN_HERE,
  rowsAbove,
} from "../ui/src/installed.ts";
import type { ServiceEntry } from "../ui/src/suites.ts";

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
          // What cannot be done here first, then what can be done elsewhere.
          cannot: [KEY_ON_ITS_MACHINE],
          needs: [KEY_IN_ITS_SETTINGS],
          worker: "gateway",
        },
        // A sign-in and one by hand with no row above: one line, saying it cannot be done here.
        { cannot: [NO_SIGN_IN_HERE], needs: [], worker: "migros" },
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
      needing: [{ cannot: [NO_SIGN_IN_HERE], needs: [], worker: "migros" }],
      nothing: 1,
    }
  );
});

test("a worker whose services have rows above is not listed again, whoever registered them", () => {
  const services: readonly ServiceEntry[] = [
    ...sample.services.map((service) =>
      service.id === "gmail" || service.id === "google-drive"
        ? { ...service, owner: service.id }
        : service
    ),
    {
      accounts: [],
      id: "beeper",
      name: "Beeper",
      owner: "messages-beeper",
      sign_in_url: "https://engine.example.com:3111/connect#beeper",
      suite: "beeper",
      suite_name: "Beeper",
      takes: "key",
    },
  ];
  const installed = installedOf(
    [
      { needs: ["account"], worker: "gmail" },
      { needs: ["account"], worker: "google-drive" },
      { needs: ["account"], worker: "todoist" },
      { needs: [{ key: { setting: "key" } }], worker: "messages-beeper" },
      { needs: ["account", "sign_in_by_hand"], worker: "chat-bridge" },
      { needs: ["account"], worker: "health-scale" },
    ],
    rowsAbove(services, ["chat-bridge"])
  );
  // Each of those is its row above; only the one with no row is listed.
  assert.deepEqual(installed.needing, [
    { cannot: [NO_SIGN_IN_HERE], needs: [], worker: "health-scale" },
  ]);
});

test("a worker that signs in but has no row says it can't be connected here, never that an account is connected here", () => {
  // As withings declares it: an account through connect, with no service connect lists.
  const { needing } = installedOf(
    [{ needs: ["account"], worker: "withings" }],
    rowsAbove(sample.services, [])
  );
  assert.deepEqual(needing, [
    { cannot: [NO_SIGN_IN_HERE], needs: [], worker: "withings" },
  ]);
  assert.doesNotMatch(JSON.stringify(needing), /An account connected here/u);
});
