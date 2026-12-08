// The functions that refuse: each fails with NotOffered, naming why and the route planned.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect";

import {
  blockUser,
  createSite,
  downloadFile,
  downloadFolder,
  downloadRevision,
  getSettings,
  installApp,
  listActivity,
  listComputers,
  listLabelDefinitions,
  listSpam,
  NotOffered,
  reportFile,
  requestAccess,
  requestSignature,
  restoreRevision,
  updateSettings,
  uploadFile,
} from "./contracts.ts";
import type { Plan } from "./contracts.ts";
import { note } from "./drive.ts";

const refuse = <I>(
  contract: FunctionSpec<I, object, NotOffered> & { readonly plan: Plan }
) =>
  implement(contract, () =>
    note({ refused: { capability: contract.plan.capability } }).pipe(
      Effect.andThen(Effect.fail(new NotOffered(contract.plan)))
    )
  );

export const plannedFunctions = [
  refuse(downloadFile),
  refuse(uploadFile),
  refuse(downloadFolder),
  refuse(downloadRevision),
  refuse(restoreRevision),
  refuse(listActivity),
  refuse(listLabelDefinitions),
  refuse(requestAccess),
  refuse(blockUser),
  refuse(listSpam),
  refuse(reportFile),
  refuse(getSettings),
  refuse(updateSettings),
  refuse(listComputers),
  refuse(requestSignature),
  refuse(installApp),
  refuse(createSite),
] as const;
