// The functions that refuse: NotOffered names why and the route planned; NotPossible says why no
// route will do it for an agent. Each is served by person-approval's refusing(), which puts why
// on the wide event and fails, reaching nothing.
import { implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";

import {
  changePassword,
  createApiKey,
  createDirectory,
  createDomain,
  deleteAccount,
  describeDeleteAccount,
  describeUpgradePlan,
  importAliases,
  NotOffered,
  NotPossible,
  setMailboxPgp,
  twoFactor,
  upgradePlan,
} from "./contracts.ts";
import { accountName } from "./service.ts";

export const createDomainLive = implement(
  createDomain,
  refusing(createDomain, () => new NotOffered(createDomain.plan))
);
export const createDirectoryLive = implement(
  createDirectory,
  refusing(createDirectory, () => new NotOffered(createDirectory.plan))
);
export const setMailboxPgpLive = implement(
  setMailboxPgp,
  refusing(setMailboxPgp, () => new NotOffered(setMailboxPgp.plan))
);
export const importAliasesLive = implement(
  importAliases,
  refusing(importAliases, () => new NotOffered(importAliases.plan))
);

export const changePasswordLive = implement(
  changePassword,
  refusing(changePassword, () => new NotPossible(changePassword.why))
);
export const twoFactorLive = implement(
  twoFactor,
  refusing(twoFactor, () => new NotPossible(twoFactor.why))
);
export const createApiKeyLive = implement(
  createApiKey,
  refusing(createApiKey, () => new NotPossible(createApiKey.why))
);
export const deleteAccountLive = implement(
  deleteAccount,
  refusing(deleteAccount, () => new NotPossible(deleteAccount.why))
);
export const upgradePlanLive = implement(
  upgradePlan,
  refusing(upgradePlan, () => new NotPossible(upgradePlan.why))
);

export const describeUpgradePlanLive = implementDescription(
  describeUpgradePlan,
  ({ account }: typeof upgradePlan.input.Type) =>
    `Buy or change the plan of ${accountName(account)}`
);

export const describeDeleteAccountLive = implementDescription(
  describeDeleteAccount,
  ({ account }: typeof deleteAccount.input.Type) =>
    `Delete ${accountName(account)} and every alias in it for good`
);
