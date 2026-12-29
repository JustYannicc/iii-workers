// Each refuses with why and, where there is one, the route a person takes instead. A write says
// why in its contract (`refuses`) and is served by person-approval's `refusing`; `refuse` serves a
// read, which takes no `refuses`.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";
import { quotedName } from "person-approval/line";

import { NotPossible } from "../contracts/errors.ts";
import {
  confirmPlayed,
  describeEditAutomation,
  describeInstallAddon,
  describeManageUsers,
  describePairDevice,
  describeRestoreBackup,
  describeStartAppliance,
  editAutomation,
  editDashboard,
  installAddon,
  manageUsers,
  pairDevice,
  restoreBackup,
  startAppliance,
  streamCamera,
} from "../contracts/routes.ts";

const refuse = (what: string, reason: string, route: string | null) =>
  Effect.gen(function* refused() {
    const log = yield* EvlogLogger;
    log.set({ home: { refused: what } });
    return yield* new NotPossible({ reason, route });
  });

export const pairDeviceLive = implement(
  pairDevice,
  refusing(
    pairDevice,
    () =>
      new NotPossible({
        reason:
          "pairing starts at the device: a person puts it into pairing mode (a button, a power cycle) near the hub or radio",
        route:
          "the backend's own interface; in Home Assistant, Settings → Devices & services → Add device",
      })
  )
);

export const streamCameraLive = implement(streamCamera, () =>
  refuse(
    "stream",
    "a live stream is not an answer a function can give; smart-home::image gives the current picture",
    "the backend's own interface or app"
  )
);

export const editAutomationLive = implement(
  editAutomation,
  refusing(
    editAutomation,
    () =>
      new NotPossible({
        reason:
          "automations, scripts and scenes are written in the backend, not through this layer",
        route:
          "the backend's own interface, or its MCP server through iii's mcp-client",
      })
  )
);

export const confirmPlayedLive = implement(confirmPlayed, () =>
  refuse(
    "confirm",
    "a backend reports that a player accepted a clip, never that it was heard",
    "a worker on the home network that listens to the speaker"
  )
);

export const startApplianceLive = implement(
  startAppliance,
  refusing(
    startAppliance,
    () =>
      new NotPossible({
        reason:
          "an appliance starts a programme from afar only when someone armed it for remote start on the appliance itself; once armed, its programme and start are actions, through smart-home::actions::ask",
        route: null,
      })
  )
);

export const editDashboardLive = implement(
  editDashboard,
  refusing(
    editDashboard,
    () =>
      new NotPossible({
        reason:
          "a dashboard is drawn and arranged in the backend, not through this layer",
        route:
          "the backend's own interface; in Home Assistant, Settings → Dashboards",
      })
  )
);

export const installAddonLive = implement(
  installAddon,
  refusing(
    installAddon,
    () =>
      new NotPossible({
        reason:
          "installing or configuring software on the backend's host is the host owner's to do; starting, stopping or restarting an add-on is an action, through smart-home::actions::ask",
        route:
          "the backend's own interface; in Home Assistant, Settings → Add-ons",
      })
  )
);

export const restoreBackupLive = implement(
  restoreBackup,
  refusing(
    restoreBackup,
    () =>
      new NotPossible({
        reason:
          "restoring replaces the whole home's setup and restarts the backend; taking a backup is an action, through smart-home::actions::ask",
        route:
          "the backend's own interface; in Home Assistant, Settings → System → Backups",
      })
  )
);

export const manageUsersLive = implement(
  manageUsers,
  refusing(
    manageUsers,
    () =>
      new NotPossible({
        reason:
          "who may use the home, and with which rights, is a person's to decide",
        route:
          "the backend's own interface; in Home Assistant, Settings → People",
      })
  )
);

// What the person deciding would read, were a route built; approval-gate calls these.
export const describeEditAutomationLive = implementDescription(
  describeEditAutomation,
  ({ automation }: typeof editAutomation.input.Type) =>
    automation === undefined
      ? "Create an automation in the home"
      : `Change the automation ${automation}`
);

export const describeStartApplianceLive = implementDescription(
  describeStartAppliance,
  ({ appliance, programme }: typeof startAppliance.input.Type) =>
    `Start ${programme === undefined ? "a programme" : quotedName(programme)} on ${appliance}`
);

export const describeRestoreBackupLive = implementDescription(
  describeRestoreBackup,
  ({ backend }: typeof restoreBackup.input.Type) =>
    `Restore a backup over the whole home${backend === undefined ? "" : ` on ${backend}`}`
);

export const describeManageUsersLive = implementDescription(
  describeManageUsers,
  ({ backend }: typeof manageUsers.input.Type) =>
    `Change who may use the home${backend === undefined ? "" : ` on ${backend}`}`
);

export const describePairDeviceLive = implementDescription(
  describePairDevice,
  ({ backend }: typeof pairDevice.input.Type) =>
    `Let a new device into the home${backend === undefined ? "" : ` on ${backend}`}`
);

export const describeInstallAddonLive = implementDescription(
  describeInstallAddon,
  ({ backend }: typeof installAddon.input.Type) =>
    `Install or change software on the home's host${backend === undefined ? "" : ` of ${backend}`}`
);
