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
        "smart-home::actions::ask": {
          action: "light.turn_on",
        },
        "smart-home::actions::call": {
          action: "light.turn_on",
        },
        "smart-home::actions::call-sensitive": {
          quote: "q1",
          words: "Open the door",
        },
        "smart-home::addons::install": {},
        "smart-home::appliances::start": {
          appliance: "home-assistant:washer.one",
        },
        "smart-home::automations::edit": {},
        "smart-home::automations::enable": {
          automation: "home-assistant:automation.night",
          enabled: true,
        },
        "smart-home::automations::run": {
          automation: "home-assistant:automation.night",
        },
        "smart-home::backups::restore": {},
        "smart-home::changes::report": {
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
        "smart-home::dashboards::edit": {},
        "smart-home::devices::pair": {},
        "smart-home::media::control": {
          command: "pause",
          players: ["home-assistant:media_player.desk"],
        },
        "smart-home::media::play": {
          media: "Jazz",
          players: ["home-assistant:media_player.desk"],
        },
        "smart-home::media::play-from-storage": {
          bucket: "b",
          key: "a.mp3",
          players: ["home-assistant:media_player.desk"],
        },
        "smart-home::scenes::activate": {
          scene: "home-assistant:scene.evening",
        },
        "smart-home::users::manage": {},
        "smart-home::vacuums::clean": {
          vacuum: "home-assistant:vacuum.robi",
        },
        "smart-home::vacuums::command": {
          command: "dock",
          vacuum: "home-assistant:vacuum.robi",
        },
      },
      exported: Object.values(contracts),
      takesMore: {
        "smart-home::changes::report":
          "A backend is released apart from the layer, and a newer one may say more of a change, which has to arrive all the same.",
      },
    }),
    []
  );
});
