import { Clock, Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { canSeeAccountEmails } from "./account-email-access.ts";
import { AccountEmails, directoryKey } from "./accounts.ts";
import { putBack } from "./balance-apply.ts";
import {
  balanceApply,
  BalanceFailed,
  balanceExplain,
  balanceShares,
} from "./balance-contract.ts";
import { shares } from "./balance-rule.ts";
import { modeOf } from "./balance-settings.ts";
import { appliedStore, balanceLock, balanceStore } from "./balance-store.ts";
import { switchOn } from "./balance-switch.ts";
import { nudgeBalance } from "./balance-triggers.ts";
import { UnknownInstance } from "./failures.ts";
import { present } from "./fields.ts";
import { open } from "./handlers.ts";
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
      const [latest, issue, applied] = yield* Effect.all([
        store.latestAll,
        store.issue,
        (yield* appliedStore(instance)).read,
      ]);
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
      const result = {
        instance: instance.name,
        vendors,
        ...present({
          applying:
            applied === undefined
              ? undefined
              : {
                  notes: [...applied.left, ...applied.notes],
                  providers: applied.state === "on" ? applied.providers : [],
                  unfinished: applied.state === "leaving",
                },
        }),
      };
      return issue === undefined ? result : { ...result, issue };
    })
);

/** Only a person at the Models page switches this; a run never does. */
export const balanceApplyLive = implement(
  balanceApply,
  ({ instance: name, providers: named }) =>
    Effect.gen(function* applyHandler() {
      const { connection, log } = yield* open(name).pipe(
        Effect.mapError((failure) =>
          failure._tag === "UnknownInstance" ||
          failure._tag === "DestinationNotAllowed"
            ? failure
            : new BalanceFailed({
                instance: failure.instance,
                reason: failure._tag,
                step: "open instance",
              })
        )
      );
      const instance = connection.instance.name;
      const providers = [...new Set(named)].toSorted();
      const notes = yield* balanceLock(connection.instance.url)
        .withPermit(
          Effect.gen(function* switchLocked() {
            const store = yield* appliedStore(connection.instance);
            const applied = yield* store.read;
            if (providers.length > 0) {
              const at = new Date(yield* Clock.currentTimeMillis).toISOString();
              const { balance } = yield* settings.get;
              yield* switchOn(
                connection,
                store,
                applied,
                providers,
                balance,
                at
              );
              return [];
            }
            return applied === undefined || applied.state === "off"
              ? yield* store.forget.pipe(Effect.as([]))
              : yield* putBack(connection, store, applied);
          })
        )
        .pipe(
          // Also after a failure: the next run puts back what was cut.
          Effect.ensuring(nudgeBalance(instance, "settings"))
        );
      log.set({ balance: { applying: providers, notes } });
      return { notes, providers, unfinished: false };
    })
);
