// The functions that refuse: NotOffered names why and the route planned; NotPossible says why no
// route will do it for an agent. Neither sends anything.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect";

import {
  changePassword,
  createApiKey,
  createDirectory,
  createDomain,
  deleteAccount,
  importAliases,
  NotOffered,
  NotPossible,
  setMailboxPgp,
  twoFactor,
  upgradePlan,
  watchAccount,
} from "./contracts.ts";
import type { Impossible, Plan } from "./contracts.ts";
import { note } from "./service.ts";

const noted = (capability: string) => note({ refused: capability });

const refuse = <I, O, E>(
  contract: FunctionSpec<I, O, E | NotOffered> & { readonly plan: Plan }
) =>
  implement(contract, () =>
    noted(contract.plan.capability).pipe(
      Effect.andThen(Effect.fail(new NotOffered(contract.plan)))
    )
  );

const notPossible = <I, O, E>(
  contract: FunctionSpec<I, O, E | NotPossible> & { readonly why: Impossible }
) =>
  implement(contract, () =>
    noted(contract.why.capability).pipe(
      Effect.andThen(Effect.fail(new NotPossible(contract.why)))
    )
  );

export const createDomainLive = refuse(createDomain);
export const createDirectoryLive = refuse(createDirectory);
export const setMailboxPgpLive = refuse(setMailboxPgp);
export const importAliasesLive = refuse(importAliases);
export const watchAccountLive = refuse(watchAccount);

export const changePasswordLive = notPossible(changePassword);
export const twoFactorLive = notPossible(twoFactor);
export const createApiKeyLive = notPossible(createApiKey);
export const deleteAccountLive = notPossible(deleteAccount);
export const upgradePlanLive = notPossible(upgradePlan);
