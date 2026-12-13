import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { canSeeAccountEmails } from "./account-email-access.ts";
import { AccountEmails, directoryKey } from "./accounts.ts";
import { balanceExplain, balanceShares } from "./balance-contract.ts";
import { shares } from "./balance-rule.ts";
import { modeOf } from "./balance-settings.ts";
import { balanceStore } from "./balance-store.ts";
import { UnknownInstance } from "./failures.ts";
import { settings } from "./settings.ts";

export const balanceSharesLive = implement(
  balanceShares,
  ({ accounts, now, settings: rule }) =>
    Effect.sync(() => ({ vendors: shares(accounts, Date.parse(now), rule) }))
);

export const balanceExplainLive = implement(
  balanceExplain,
  ({ instance: name }) =>
    Effect.gen(function* explainHandler() {
      const log = yield* EvlogLogger;
      const { balance, instances } = yield* settings.get;
      const instance =
        name === undefined
          ? instances[0]
          : instances.find((each) => each.name === name);
      if (instance === undefined) {
        return yield* new UnknownInstance({
          instance: name ?? "",
          known: instances.map((each) => each.name),
        });
      }
      log.set({ gateway: { instance: instance.name } });
      const store = yield* balanceStore(instance.name);
      const [latest, issue] = yield* Effect.all([store.latestAll, store.issue]);
      const includeEmail = yield* canSeeAccountEmails;
      const knownEmails = includeEmail
        ? yield* Effect.serviceOption(AccountEmails)
        : Option.none();
      const emails = Option.getOrUndefined(knownEmails)?.get(
        directoryKey(instance)
      );
      const vendors = latest.map((result) => ({
        ...result,
        accounts: result.accounts.map((account) => {
          const email = emails?.get(account.index);
          return email === undefined ? account : { ...account, email };
        }),
        mode: modeOf(balance, result.kind),
      }));
      log.set({
        balance: {
          vendors: vendors.map(({ kind, mode, workedOutAt }) => ({
            kind,
            mode,
            workedOutAt,
          })),
        },
      });
      const result = { instance: instance.name, vendors };
      return issue === undefined ? result : { ...result, issue };
    })
);
