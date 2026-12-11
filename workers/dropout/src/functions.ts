// The handlers. Every one refuses: with NotOffered where the web sessions route serves it, so
// serving that route changes these handlers and never a contract or a caller, and with NotPossible
// for marking watched, which Dropout's own app does not let a person do (src/plans.ts).
import { Effect, Layer } from "effect";
import { EvlogLogger, guard, implement, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { backendContracts, versionLive } from "watching/backend";

import {
  changeMembership,
  getSeries,
  listEpisodes,
  listProfiles,
  listSeries,
  NotOffered,
  NotPossible,
  searchVideos,
} from "./contracts.ts";
import type { ProviderFailure } from "./contracts.ts";
import type { Plan } from "./plans.ts";
import { plans, reasonFor, routeFor, WATCHED } from "./plans.ts";
import { settings } from "./settings.ts";

/** The account a call names, when its contract takes one. */
const accountOf = (input: unknown): string | undefined =>
  typeof input === "object" &&
  input !== null &&
  "account" in input &&
  typeof input.account === "string"
    ? input.account
    : undefined;

/** A handler that puts what it refused on the wide event, then fails with `failure`. */
const refusing = <I, O>(
  contract: FunctionSpec<I, O, ProviderFailure>,
  capability: string,
  failure: () => ProviderFailure
) =>
  implement(contract, (input) =>
    Effect.gen(function* refused() {
      const log = yield* EvlogLogger;
      const { profiles } = yield* settings.get;
      // A call without an account uses the default account, whose name is not known here.
      const account = accountOf(input);
      log.set({
        dropout:
          account === undefined
            ? { refused: capability }
            : {
                account,
                profile: Object.hasOwn(profiles, account)
                  ? profiles[account]
                  : "main",
                refused: capability,
              },
      });
      return yield* Effect.fail(failure());
    })
  );

const refuse = <I, O>(
  contract: FunctionSpec<I, O, ProviderFailure>,
  plan: Plan
) =>
  refusing(
    contract,
    plan.capability,
    () =>
      new NotOffered({
        capability: plan.capability,
        reason: reasonFor(plan),
        route: routeFor(plan),
        service: "dropout",
      })
  );

const watching = backendContracts("dropout");

/** What the watching layer calls: every operation it has, and the contract's version, for Dropout. */
export const watchingLive = [
  versionLive("dropout"),
  refuse(watching.lists, plans.lists),
  refuse(watching.listItems, plans.listItems),
  refuse(watching.addToList, plans.listAdd),
  refuse(watching.removeFromList, plans.listRemove),
  refuse(watching.subscriptions, plans.subscriptions),
  refuse(watching.releases, plans.releases),
  refuse(watching.progress, plans.progress),
  refuse(watching.setProgress, plans.setProgress),
  refusing(
    watching.setWatched,
    WATCHED.capability,
    () => new NotPossible({ ...WATCHED, service: "dropout" })
  ),
  refuse(watching.history, plans.history),
] as const;

/** What only Dropout has. */
export const dropoutLive = [
  refuse(listSeries, plans.series),
  refuse(getSeries, plans.seriesOne),
  refuse(listEpisodes, plans.episodes),
  refuse(searchVideos, plans.search),
  refuse(listProfiles, plans.profiles),
] as const;

/** Everything that moves the person's money: one class, whatever it is. */
export const moneyLive = [
  refuse(changeMembership, plans.membershipChange),
] as const;

/**
 * What moves money, served behind the rules' guard: each call asks the rules first, a call they
 * hold never runs, and one they let through, for any reason, refuses with NotOffered. So a hold
 * alone, a standing rule or a permissive mode changes nothing (tests/approval.test.ts).
 */
export const spending = serve(...moneyLive).pipe(Layer.provide(guard()));
