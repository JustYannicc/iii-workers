// What a person does at home that no function can do. Each has a function of its own that
// refuses with NotPossible, saying why and where a person does it instead, so an agent asked for
// it finds the answer where it looks for the action. A write is declared as the write it would
// be: one that would act in the world or let someone else in is marked so, says why it refuses
// (`refuses`) and keeps its describe line for the day a route exists.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { NotPossible } from "./errors.ts";
import { BackendId, HomeId, optional } from "./shapes.ts";

/** Never answered: each of these refuses. */
const never = Schema.Struct({
  done: Schema.Literal(false).annotate({
    description: "Never returned: the function always fails with NotPossible.",
  }),
});

/** Pairing lets a device into the home's network (`onBehalf: "acts_physically"`): it refuses first. */
export const pairDevice = defineFunction({
  approvalDescribe: describeId({ id: "smart-home::devices::pair" }),
  description:
    "Pairing a new device. Always refuses with NotPossible: pairing starts at the device, and the backend's own interface takes it from there.",
  error: Schema.Union([NotPossible, NeedsPersonApproval]),
  id: "smart-home::devices::pair",
  title: "How to pair a device",
  input: takesOnly(
    Schema.Struct({
      backend: optional(BackendId, "The backend the device would join."),
    })
  ),
  onBehalf: "acts_physically",
  output: never,
  refuses:
    "pairing starts at the device, and the backend's own interface takes it from there",
});

export const streamCamera = defineFunction({
  description:
    "A camera's live stream. Always refuses with NotPossible: smart-home::image gives the current picture; a stream is watched in the backend's own interface.",
  error: NotPossible,
  id: "smart-home::cameras::stream",
  title: "How to stream a camera",
  input: Schema.Struct({ camera: HomeId }),
  output: never,
  readOnly: true,
});

/** An automation acts in the world whenever it fires (`onBehalf: "acts_physically"`), so once a route exists it runs only on the person's approval of exactly that edit. None does: it refuses first. */
export const editAutomation = defineFunction({
  approvalDescribe: describeId({ id: "smart-home::automations::edit" }),
  description:
    "Creating or editing an automation, a script or a scene. Always refuses with NotPossible: they are written in the backend's own interface or through its MCP server.",
  error: Schema.Union([NotPossible, NeedsPersonApproval]),
  id: "smart-home::automations::edit",
  title: "How to edit an automation",
  input: takesOnly(
    Schema.Struct({
      automation: optional(
        HomeId,
        "The automation, script or scene to change; none to create one."
      ),
    })
  ),
  onBehalf: "acts_physically",
  output: never,
  refuses:
    "automations, scripts and scenes are written in the backend, not through this layer",
});

export const confirmPlayed = defineFunction({
  description:
    "Whether a speaker really played a clip. Always refuses with NotPossible: a backend reports only that it accepted the clip.",
  error: NotPossible,
  id: "smart-home::media::confirm",
  title: "How to confirm playback",
  input: Schema.Struct({ player: HomeId }),
  output: never,
  readOnly: true,
});

/** Starting an appliance acts in the world (`onBehalf: "acts_physically"`). Unarmed, none can be started from afar: it refuses first. */
export const startAppliance = defineFunction({
  approvalDescribe: describeId({ id: "smart-home::appliances::start" }),
  description:
    "Starting an appliance's programme from afar when nobody armed it for remote start. Always refuses with NotPossible; an armed one starts through smart-home::actions::ask.",
  error: Schema.Union([NotPossible, NeedsPersonApproval]),
  id: "smart-home::appliances::start",
  title: "How to start an appliance",
  input: takesOnly(
    Schema.Struct({
      appliance: HomeId,
      programme: optional(Schema.NonEmptyString, "The programme to start."),
    })
  ),
  onBehalf: "acts_physically",
  output: never,
  refuses:
    "an appliance starts from afar only when someone armed it for remote start on the appliance itself",
});

export const editDashboard = defineFunction({
  description:
    "Creating or changing a dashboard. Always refuses with NotPossible: dashboards are drawn in the backend's own interface.",
  error: NotPossible,
  id: "smart-home::dashboards::edit",
  title: "How to edit a dashboard",
  input: takesOnly(
    Schema.Struct({
      backend: optional(BackendId, "The backend whose dashboard it is."),
    })
  ),
  // The person's own dashboards: it reaches nobody else.
  onBehalf: "nobody_else",
  output: never,
  refuses:
    "a dashboard is drawn and arranged in the backend, not through this layer",
});

/** An add-on is software on the home's host, with the host's reach (`onBehalf: "acts_physically"`): it refuses first. */
export const installAddon = defineFunction({
  approvalDescribe: describeId({ id: "smart-home::addons::install" }),
  description:
    "Installing, removing or configuring an add-on of the backend's host. Always refuses with NotPossible; starting, stopping or restarting one is an action, through smart-home::actions::ask.",
  error: Schema.Union([NotPossible, NeedsPersonApproval]),
  id: "smart-home::addons::install",
  title: "How to install an add-on",
  input: takesOnly(
    Schema.Struct({
      backend: optional(BackendId, "The backend whose host it is."),
    })
  ),
  onBehalf: "acts_physically",
  output: never,
  refuses:
    "installing or configuring software on the backend's host is the host owner's to do",
});

/**
 * Restoring replaces every automation and device setting, the whole home's setup, which no approval
 * of one call bounds (`onBehalf: "administers"`): never through an agent, it refuses, and keeps its
 * describe line.
 */
export const restoreBackup = defineFunction({
  approvalDescribe: describeId({ id: "smart-home::backups::restore" }),
  description:
    "Restoring a backup. Always refuses with NotPossible: it replaces the whole home's setup, so a person does it in the backend's own interface; taking a backup is an action, through smart-home::actions::ask.",
  error: Schema.Union([NotPossible, NeedsPersonApproval]),
  id: "smart-home::backups::restore",
  title: "How to restore a backup",
  input: takesOnly(
    Schema.Struct({
      backend: optional(BackendId, "The backend the backup is of."),
    })
  ),
  onBehalf: "administers",
  output: never,
  refuses:
    "restoring replaces the whole home's setup, so a person does it in the backend's own interface",
});

/**
 * Adding or changing a user changes who else may use the home, other people's accounts, which no
 * approval of one call bounds (`onBehalf: "administers"`): never through an agent, it refuses, and
 * keeps its describe line.
 */
export const manageUsers = defineFunction({
  approvalDescribe: describeId({ id: "smart-home::users::manage" }),
  description:
    "Adding, removing or changing who may use the home's backend. Always refuses with NotPossible: accounts are a person's to manage, in the backend's own interface.",
  error: Schema.Union([NotPossible, NeedsPersonApproval]),
  id: "smart-home::users::manage",
  title: "How to manage home users",
  input: takesOnly(
    Schema.Struct({
      backend: optional(BackendId, "The backend whose users they are."),
    })
  ),
  onBehalf: "administers",
  output: never,
  refuses: "accounts are a person's to manage, in the backend's own interface",
});

/** What approval-gate would show the person deciding each of these, were a route built. */
export const describeEditAutomation = describeContract(editAutomation);
export const describePairDevice = describeContract(pairDevice);
export const describeInstallAddon = describeContract(installAddon);
export const describeStartAppliance = describeContract(startAppliance);
export const describeRestoreBackup = describeContract(restoreBackup);
export const describeManageUsers = describeContract(manageUsers);
