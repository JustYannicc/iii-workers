// The functions that refuse: each fails with NotOffered, naming why and the route planned.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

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
  reportFile,
  requestAccess,
  requestSignature,
  updateSettings,
} from "./contracts.ts";
import type { Failure, Plan } from "./contracts.ts";
import { note } from "./drive.ts";

const refuse = <I, O>(
  contract: FunctionSpec<I, O, NotOffered | typeof Failure.Type> & {
    readonly plan: Plan;
  }
) =>
  implement(contract, () =>
    note({ refused: { capability: contract.plan.capability } }).pipe(
      Effect.andThen(Effect.fail(new NotOffered(contract.plan)))
    )
  );

export const plannedFunctions = [
  refuse(downloadFolder),
  refuse(listActivity),
  refuse(listLabelDefinitions),
  refuse(createAppFile),
  refuse(requestAccess),
  refuse(blockUser),
  refuse(listSpam),
  refuse(reportFile),
  refuse(getSettings),
  refuse(updateSettings),
  refuse(listComputers),
  refuse(requestSignature),
  refuse(installApp),
] as const;
