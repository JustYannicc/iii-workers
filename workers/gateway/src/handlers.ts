// The four reads. Each invocation's wide event names the instance and the accounts by label.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { canSeeAccountEmails } from "./account-email-access.ts";
import {
  countByKind,
  emailOf,
  labelOf,
  readAccounts,
  toAccount,
  toUsage,
} from "./accounts.ts";
import { defaultWeeklyReservePercent } from "./capacity-settings.ts";
import { accountsList, modelsList, status, usageRead } from "./contracts.ts";
import { speedsFor } from "./dial-readings.ts";
import { present } from "./fields.ts";
import { connect } from "./management.ts";
import { readModels } from "./models.ts";
import { settings } from "./settings.ts";

/** The invocation's wide event and the instance it names, connected, with the instance on the event. */
export const open = (name: string | undefined) =>
  Effect.gen(function* openInstance() {
    const log = yield* EvlogLogger;
    const connection = yield* connect(name).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          if ("instance" in failure) {
            log.set({ gateway: { instance: failure.instance } });
          }
        })
      )
    );
    log.set({ gateway: { instance: connection.instance.name } });
    return { connection, log };
  });

const Flag = Schema.Struct({ "usage-statistics-enabled": Schema.Boolean });
const Strategy = Schema.Struct({ strategy: Schema.String });

export const statusLive = implement(status, ({ instance: name }) =>
  Effect.gen(function* statusHandler() {
    const { connection, log } = yield* open(name);
    // One after the other: connect asks this while its page is open, and a key the proxy stops
    // accepting is then refused once here, not three times (it bans an address at five).
    const { entries, headers } = yield* readAccounts(connection);
    const statistics = yield* connection.read("usage-statistics-enabled", Flag);
    const routing = yield* connection.read("routing/strategy", Strategy);
    const version = headers["x-cpa-version"];
    log.set({
      gateway: {
        accounts: entries.map((entry) => labelOf(connection.instance, entry)),
        routingStrategy: routing.body.strategy,
        usageStatistics: statistics.body["usage-statistics-enabled"],
        version: version ?? "unknown",
      },
    });
    return {
      accounts: countByKind(entries),
      instance: connection.instance.name,
      routingStrategy: routing.body.strategy,
      usageStatistics: statistics.body["usage-statistics-enabled"],
      ...present({
        buildDate: headers["x-cpa-build-date"],
        commit: headers["x-cpa-commit"],
        version,
      }),
    };
  })
);

export const accountsListLive = implement(accountsList, ({ instance: name }) =>
  Effect.gen(function* accountsListHandler() {
    const { connection, log } = yield* open(name);
    const { entries, observedAt } = yield* readAccounts(connection);
    const includeEmail = yield* canSeeAccountEmails;
    const accounts = entries.map((entry) => ({
      ...toAccount(connection.instance, entry),
      ...present({ email: includeEmail ? emailOf(entry) : undefined }),
    }));
    log.set({
      gateway: {
        accounts: accounts.map((account) => ({
          available: account.available,
          kind: account.kind,
          label: account.label,
          limits: account.limits.windows.map(
            (window) => `${window.name}:${window.usedPercent ?? "?"}%`
          ),
        })),
      },
    });
    const pace = includeEmail
      ? yield* speedsFor(connection.instance, accounts, observedAt)
      : undefined;
    return {
      ...pace,
      accounts,
      weeklyReservePercent:
        (yield* settings.get).weeklyReservePercent ??
        defaultWeeklyReservePercent,
      instance: connection.instance.name,
      observedAt: new Date(observedAt).toISOString(),
    };
  })
);

export const modelsListLive = implement(modelsList, ({ instance: name }) =>
  Effect.gen(function* modelsListHandler() {
    const { connection, log } = yield* open(name);
    const { entries } = yield* readAccounts(connection);
    log.set({
      gateway: {
        accounts: entries.map((entry) => labelOf(connection.instance, entry)),
      },
    });
    const models = yield* readModels(connection, entries);
    log.set({ gateway: { models: models.length } });
    return { instance: connection.instance.name, models };
  })
);

export const usageReadLive = implement(usageRead, ({ instance: name }) =>
  Effect.gen(function* usageReadHandler() {
    const { connection, log } = yield* open(name);
    const { entries, observedAt } = yield* readAccounts(connection);
    const accounts = entries.map((entry) =>
      toUsage(connection.instance, entry, observedAt)
    );
    const entered = yield* connection.enteredKeys;
    const enteredKeys = entered.counts ?? "unknown";
    log.set({
      gateway: {
        accounts: accounts.map(({ failed, label, succeeded }) => ({
          failed,
          label,
          succeeded,
        })),
        enteredKeys,
        ...present({ enteredKeysStatus: entered.status }),
      },
    });
    return {
      accounts,
      byKind: countByKind(entries),
      enteredKeys,
      instance: connection.instance.name,
      observedAt: new Date(observedAt).toISOString(),
    };
  })
);
