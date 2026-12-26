// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no home behind it.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "home::actions::ask": {
          action: "light.turn_on",
        },
        "home::actions::call": {
          action: "light.turn_on",
        },
        "home::actions::call-sensitive": {
          quote: "q1",
          words: "Open the door",
        },
        "home::addons::install": {},
        "home::appliances::start": { appliance: "home-assistant:washer.one" },
        "home::automations::edit": {},
        "home::automations::enable": {
          automation: "home-assistant:automation.night",
          enabled: true,
        },
        "home::automations::run": {
          automation: "home-assistant:automation.night",
        },
        "home::backups::restore": {},
        "home::changes::report": {
          changes: [
            {
              area: "x1",
              attributes: {},
              changedAt: "x1",
              device: "x1",
              deviceClass: "x1",
              entity: "light.desk",
              key: "x1",
              kind: "x1",
              name: "Trip",
              platform: "x1",
              state: "x1",
              unit: "x1",
              updatedAt: "x1",
              attributesOnly: true,
              previous: "x1",
            },
          ],
        },
        "home::dashboards::edit": {},
        "home::devices::pair": {},
        "home::media::control": {
          command: "pause",
          players: ["home-assistant:media_player.desk"],
        },
        "home::media::play": {
          media: "Jazz",
          players: ["home-assistant:media_player.desk"],
        },
        "home::media::play-from-storage": {
          bucket: "b",
          key: "a.mp3",
          players: ["home-assistant:media_player.desk"],
        },
        "home::scenes::activate": {
          scene: "home-assistant:scene.evening",
        },
        "home::users::manage": {},
        "home::vacuums::clean": {
          vacuum: "home-assistant:vacuum.robi",
        },
        "home::vacuums::command": {
          command: "dock",
          vacuum: "home-assistant:vacuum.robi",
        },
      },
      exported: Object.values(contracts),
      takesMore: {
        "home::changes::report":
          "A backend is released apart from the layer, and a newer one may say more of a change, which has to arrive all the same.",
      },
    }),
    []
  );
});
