// Read the proxy's accounts, ask the rule for proposed shares, and keep the result per vendor.
import { Clock, Effect, Result } from "effect";
import type { Mutable } from "effect/Types";
import { implement } from "iii-effect";

import { readAccounts, toAccount } from "./accounts.ts";
import { followShares, putBack } from "./balance-apply.ts";
import type { Followed } from "./balance-apply.ts";
import { BalanceFailed, balanceRun } from "./balance-contract.ts";
import type { VendorOutcome } from "./balance-contract.ts";
import { askRule, invalidShares, ruleAccount } from "./balance-rule-output.ts";
import { SHARES_ID, modeOf } from "./balance-settings.ts";
import { appliedStore, balanceLock, balanceStore } from "./balance-store.ts";
import { BalanceRules } from "./environment.ts";
import { open } from "./handlers.ts";
import { settings } from "./settings.ts";

/** The earliest future reset or cooldown end reported by the rule. */
const nextReset = (vendors: readonly VendorOutcome[], now: number) =>
  vendors
    .flatMap(({ accounts }) =>
      accounts.flatMap(({ until, resetsAt }) => [until, resetsAt])
    )
    .filter((at): at is string => at !== undefined && Date.parse(at) > now)
    .toSorted((a, b) => Date.parse(a) - Date.parse(b))[0];

export const balanceRunLive = implement(
  balanceRun,
  ({ instance: name, trigger }) =>
    Effect.gen(function* runHandler() {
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
      return yield* balanceLock(instance).withPermit(
        Effect.gen(function* runLocked() {
          const { balance } = yield* settings.get;
          const rules = yield* BalanceRules;
          const ruleAllowed =
            balance.rule === SHARES_ID || rules.has(balance.rule);
          const fallback = ruleAllowed
            ? undefined
            : "The configured balancing rule is outside GATEWAY_BALANCE_RULES. The built-in rule was used.";
          const store = yield* balanceStore(instance);
          log.set({ balance: { trigger } });
          const { entries } = yield* readAccounts(connection).pipe(
            Effect.mapError((failure) => {
              const details = {
                instance,
                reason: failure._tag,
                step: "read accounts",
              };
              return new BalanceFailed(
                "status" in failure
                  ? { ...details, status: failure.status }
                  : details
              );
            })
          );
          const accounts = entries.map((entry) =>
            toAccount(connection.instance, entry)
          );
          const byIndex = new Map(
            accounts.map((account) => [account.index, account])
          );
          const kinds = [
            ...new Set(accounts.map(({ kind }) => kind)),
          ].toSorted();
          const off = kinds.filter((kind) => modeOf(balance, kind) === "off");
          const facts = accounts.map(ruleAccount);
          const watched = facts.filter(
            ({ kind }) => modeOf(balance, kind) === "watch"
          );
          const now = yield* Clock.currentTimeMillis;
          const workedOutAt = new Date(now).toISOString();

          const refused = (issue: string) =>
            store.saveIssue(issue).pipe(
              Effect.map(() => {
                log.set({ balance: { issue } });
                return { instance, issue, vendors: [] };
              })
            );
          const answer = yield* Effect.result(
            watched.length === 0
              ? Effect.succeed([])
              : askRule(
                  ruleAllowed ? balance : { ...balance, rule: SHARES_ID },
                  instance,
                  watched,
                  workedOutAt
                )
          );
          if (Result.isFailure(answer)) {
            if (answer.failure.reason === "invalid_output") {
              return yield* refused(
                "The balancing rule returned a result that did not match its contract."
              );
            }
            return yield* answer.failure;
          }
          const invalid = invalidShares(
            facts,
            answer.success,
            new Set(watched.map(({ kind }) => kind)),
            balance,
            now
          );
          if (invalid !== null) {
            return yield* refused(invalid);
          }
          if (fallback !== undefined) {
            yield* store.saveIssue(fallback);
          } else if ((yield* store.issue) !== undefined) {
            yield* store.clearIssue;
          }

          const vendors: VendorOutcome[] = [
            ...answer.success.map((vendor) => ({
              ...vendor,
              accounts: vendor.accounts.flatMap((share) => {
                const account = byIndex.get(share.index);
                // A validated share always has an account. Its label comes from the list.
                if (account === undefined) {
                  return [];
                }
                const labeled = { ...share, label: account.label };
                return [
                  account.weight === undefined
                    ? labeled
                    : { ...labeled, proxyWeight: account.weight },
                ];
              }),
              mode: "watch" as const,
              trigger,
              workedOutAt,
            })),
            ...off.map((kind) => ({
              accounts: [],
              even: false,
              kind,
              mode: "off" as const,
              trigger,
              workedOutAt,
            })),
          ];
          const switched = yield* appliedStore(connection.instance);
          const applied = yield* switched.read;
          const follow = (): Effect.Effect<Followed, BalanceFailed> => {
            if (applied === undefined) {
              return Effect.succeed({ weights: {} });
            }
            return applied.providers.length === 0
              ? putBack(connection, switched, applied).pipe(
                  Effect.as({ weights: {} })
                )
              : followShares({
                  applied,
                  connection,
                  now,
                  settings: balance,
                  store: switched,
                  vendors: answer.success,
                });
          };
          // The shares are kept for the page even when the proxy did not take them.
          const followed = yield* Effect.result(follow());
          const written = Result.isSuccess(followed)
            ? followed.success.weights
            : {};
          yield* store.saveLatest(
            vendors.map((vendor) => ({
              ...vendor,
              accounts: vendor.accounts.map((account) => {
                const proxyWeight = written[account.index];
                return proxyWeight === undefined
                  ? account
                  : { ...account, proxyWeight };
              }),
            }))
          );
          if (Result.isFailure(followed)) {
            return yield* followed.failure;
          }

          const reset = nextReset(vendors, now);
          const { dueAt } = followed.success;
          const next =
            dueAt !== undefined &&
            (reset === undefined || dueAt < Date.parse(reset))
              ? new Date(dueAt).toISOString()
              : reset;
          const summary = {
            next: next ?? "none",
            written: Object.fromEntries(
              Object.entries(written).map(([index, weight]) => [
                byIndex.get(index)?.label ?? "unknown",
                weight,
              ])
            ),
            vendors: vendors.map(({ accounts: shares, even, kind, mode }) => ({
              even,
              kind,
              mode,
              weights: Object.fromEntries(
                shares.map(({ label, weight, reason }) => [
                  label,
                  `${weight} ${reason}`,
                ])
              ),
            })),
          };
          log.set({
            balance:
              fallback === undefined
                ? summary
                : { ...summary, issue: fallback },
          });
          const result: Mutable<typeof balanceRun.output.Type> = {
            instance,
            vendors: vendors.map(({ kind, mode }) => ({ kind, mode })),
          };
          if (fallback !== undefined) {
            result.issue = fallback;
          }
          if (next !== undefined) {
            result.nextAt = next;
          }
          return result;
        })
      );
    })
);
