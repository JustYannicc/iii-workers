// The functions that refuse: each fails with NotOffered, naming why and the route planned. One that
// would change something is person-approval's `refusing`, which reaches nothing and asks nobody.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { refusing } from "person-approval";

import {
  blockUser,
  createAppFile,
  downloadFolder,
  getSettings,
  installApp,
  listActivity,
  listComputers,
  listLabelDefinitions,
  listSpam,
  NotOffered,
  PLANS,
  reportFile,
  requestAccess,
  requestSignature,
  updateSettings,
} from "./contracts.ts";
import { note } from "./drive.ts";

/** The refusal of a function that cannot act yet, with its reason and route. */
const notYet = ({ id }: { readonly id: string }) =>
  new NotOffered(
    PLANS.get(id) ?? { capability: id, reason: "", route: "none named" }
  );
const refusedRead = (spec: { readonly id: string }) => () =>
  note({ refused: spec.id }).pipe(Effect.andThen(Effect.fail(notYet(spec))));

export const downloadFolderLive = implement(
  downloadFolder,
  refusedRead(downloadFolder)
);
export const listActivityLive = implement(
  listActivity,
  refusedRead(listActivity)
);
export const listLabelDefinitionsLive = implement(
  listLabelDefinitions,
  refusedRead(listLabelDefinitions)
);
export const listSpamLive = implement(listSpam, refusedRead(listSpam));
export const getSettingsLive = implement(getSettings, refusedRead(getSettings));
export const listComputersLive = implement(
  listComputers,
  refusedRead(listComputers)
);
export const createAppFileLive = implement(
  createAppFile,
  refusing(createAppFile, () => notYet(createAppFile))
);
export const updateSettingsLive = implement(
  updateSettings,
  refusing(updateSettings, () => notYet(updateSettings))
);
export const requestAccessLive = implement(
  requestAccess,
  refusing(requestAccess, () => notYet(requestAccess))
);
export const blockUserLive = implement(
  blockUser,
  refusing(blockUser, () => notYet(blockUser))
);
export const reportFileLive = implement(
  reportFile,
  refusing(reportFile, () => notYet(reportFile))
);
export const requestSignatureLive = implement(
  requestSignature,
  refusing(requestSignature, () => notYet(requestSignature))
);
export const installAppLive = implement(
  installApp,
  refusing(installApp, () => notYet(installApp))
);

export const plannedFunctions = [
  downloadFolderLive,
  listActivityLive,
  listLabelDefinitionsLive,
  listSpamLive,
  getSettingsLive,
  listComputersLive,
  createAppFileLive,
  updateSettingsLive,
  requestAccessLive,
  blockUserLive,
  reportFileLive,
  requestSignatureLive,
  installAppLive,
] as const;
