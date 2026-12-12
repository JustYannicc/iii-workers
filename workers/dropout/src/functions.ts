// The handlers. Every one that reads or changes something in Dropout refuses: with NotOffered,
// naming the web sessions route, so serving that route changes these handlers and never a contract
// or a caller; and with NotPossible for marking watched, which Dropout's own app does not let a
// person do (src/refusals.ts).
import { Effect, Layer } from "effect";
import { EvlogLogger, guard, implement, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { implementDescription, refusing } from "person-approval";
import { backendContracts, versionLive } from "watching/backend";

import {
  changeMembership,
  describeMembershipChange,
  getSeries,
  listEpisodes,
  listProfiles,
  listSeries,
  NotOffered,
  NotPossible,
  searchVideos,
} from "./contracts.ts";
import type { ProviderFailure } from "./contracts.ts";
import type { Refusal } from "./refusals.ts";
import { refusals, reasonFor, routeFor, WATCHED } from "./refusals.ts";
import { settings } from "./settings.ts";

/** The account a call names, when its contract takes one. */
const accountOf = (input: unknown): string | undefined =>
  typeof input === "object" &&
  input !== null &&
  "account" in input &&
  typeof input.account === "string"
    ? input.account
    : undefined;

/** What a refused call puts on the wide event: what it refused, the account and its profile. */
const refusedFields = (account: string | undefined, capability: string) =>
  settings.get.pipe(
    Effect.map(({ profiles }) => ({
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
    }))
  );

/**
 * A refusal, with what it refused (and the account's profile) on the wide event. `account` is the
 * one the call names; a call without one uses the default account, whose name is not known here.
 */
const refusedWith = <F extends ProviderFailure>(
  account: string | undefined,
  capability: string,
  failure: () => F
) =>
  Effect.gen(function* refused() {
    const log = yield* EvlogLogger;
    log.set(yield* refusedFields(account, capability));
    return yield* Effect.fail(failure());
  });

/** A handler that puts what it refused on the wide event, then fails with `failure`. */
const refuseWith = <I, O>(
  contract: FunctionSpec<I, O, ProviderFailure>,
  capability: string,
  failure: () => ProviderFailure
) =>
  implement(contract, (input) =>
    refusedWith(accountOf(input), capability, failure)
  );

/** NotOffered for `refusal`, with the route it needs. */
const notOffered = (refusal: Refusal) => () =>
  new NotOffered({
    capability: refusal.capability,
    reason: reasonFor(refusal),
    route: routeFor(refusal),
    service: "dropout",
  });

const refuse = <I, O>(
  contract: FunctionSpec<I, O, ProviderFailure>,
  refusal: Refusal
) => refuseWith(contract, refusal.capability, notOffered(refusal));

const watching = backendContracts("dropout");

/** What the watching layer calls: every operation it has, and the contract's version, for Dropout. */
export const watchingLive = [
  versionLive("dropout"),
  refuse(watching.lists, refusals.lists),
  refuse(watching.listItems, refusals.listItems),
  refuse(watching.addToList, refusals.listAdd),
  refuse(watching.removeFromList, refusals.listRemove),
  refuse(watching.subscriptions, refusals.subscriptions),
  refuse(watching.releases, refusals.releases),
  refuse(watching.progress, refusals.progress),
  refuse(watching.setProgress, refusals.setProgress),
  refuseWith(
    watching.setWatched,
    WATCHED.capability,
    () => new NotPossible({ ...WATCHED, service: "dropout" })
  ),
  refuse(watching.history, refusals.history),
] as const;

/** What only Dropout has. */
export const dropoutLive = [
  refuse(listSeries, refusals.series),
  refuse(getSeries, refusals.seriesOne),
  refuse(listEpisodes, refusals.episodes),
  refuse(searchVideos, refusals.search),
  refuse(listProfiles, refusals.profiles),
] as const;

/**
 * Changing the membership spends money, and nothing serves its route: it refuses with NotOffered
 * at once, naming the route, before anything is asked of approval-gate, so no allow is spent.
 */
export const changeMembershipLive = implement(
  changeMembership,
  refusing(
    changeMembership,
    notOffered(refusals.membershipChange),
    ({ account }) =>
      refusedFields(account, refusals.membershipChange.capability)
  )
);

/** A membership change in one line: what, from which account, and for how much. */
const describeChange = ({
  account,
  action,
  charge,
  plan,
}: {
  readonly account?: string | undefined;
  readonly action: "change_plan" | "cancel" | "resume";
  readonly charge?:
    | { readonly cents: number; readonly currency: string }
    | undefined;
  readonly plan?: string | undefined;
}) => {
  const whose = `the Dropout membership of ${account === undefined ? "the default account" : `account ${account}`}`;
  const cost =
    charge === undefined
      ? ""
      : `, ${charge.currency} ${(charge.cents / 100).toFixed(2)} each period`;
  if (action === "cancel") {
    return `Cancel ${whose} at the end of its period`;
  }
  if (action === "resume") {
    return `Resume ${whose}${cost}`;
  }
  return `Change ${whose} to ${plan === undefined ? "another plan" : `the ${plan} plan`}${cost}`;
};

/** What the person approving a membership change reads: what, which account, how much. */
export const describeMembershipChangeLive = implementDescription(
  describeMembershipChange,
  (input: typeof changeMembership.input.Type) => describeChange(input)
);

/** Everything that moves the person's money: one class, whatever it is. */
export const moneyLive = [changeMembershipLive] as const;

/**
 * What moves money, served behind the rules' guard: each call asks the rules first, and a call they
 * hold never runs. One they let through refuses with NotOffered, whatever approval-gate decided,
 * and spends no allow (tests/approval.test.ts).
 */
export const spending = serve(...moneyLive).pipe(Layer.provide(guard()));
