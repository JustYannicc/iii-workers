// The handlers. Every one that reads or changes something in Nebula refuses with NotOffered: the
// person's Nebula is reached only through the signed-in web sessions route (src/refusals.ts says
// why each refuses), so serving that route changes these handlers and never a contract or a caller.
import { Effect, Layer } from "effect";
import { EvlogLogger, guard, implement, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { implementDescription, refusing } from "person-approval";
import { backendContracts, versionLive } from "watching/backend";

import {
  changeMembership,
  describeFollowing,
  describeMembershipChange,
  getChannel,
  getMembership,
  getVideo,
  listCategories,
  listChannelVideos,
  listVideos,
  NotOffered,
  searchVideos,
  setFollowing,
} from "./contracts.ts";
import type { ProviderFailure } from "./contracts.ts";
import type { Refusal } from "./refusals.ts";
import { refusals, reasonFor, ROUTE } from "./refusals.ts";
import { settings } from "./settings.ts";

/** What a refused call puts on the wide event: what it refused, the account, the podcasts setting. */
const refusedFields = (
  input: { readonly account?: string | undefined },
  refusal: Refusal
) =>
  settings.get.pipe(
    Effect.map(({ include_podcasts }) => ({
      nebula: {
        ...(input.account === undefined ? {} : { account: input.account }),
        include_podcasts,
        refused: refusal.capability,
      },
    }))
  );

/** A refusal, with what it refused on the wide event. */
const refused = (
  input: { readonly account?: string | undefined },
  refusal: Refusal
) =>
  Effect.gen(function* refusedCall() {
    const log = yield* EvlogLogger;
    log.set(yield* refusedFields(input, refusal));
    return yield* new NotOffered({
      capability: refusal.capability,
      reason: reasonFor(refusal),
      route: ROUTE,
      service: "nebula",
    });
  });

const refuse = <I extends { readonly account?: string | undefined }, O>(
  contract: FunctionSpec<I, O, ProviderFailure>,
  refusal: Refusal
) => implement(contract, (input) => refused(input, refusal));

const watching = backendContracts("nebula");

/** What the watching layer calls: every operation it has, and the contract's version, for Nebula. */
export const watchingLive = [
  versionLive("nebula"),
  refuse(watching.lists, refusals.lists),
  refuse(watching.listItems, refusals.listItems),
  refuse(watching.addToList, refusals.listAdd),
  refuse(watching.removeFromList, refusals.listRemove),
  refuse(watching.subscriptions, refusals.subscriptions),
  refuse(watching.releases, refusals.releases),
  refuse(watching.progress, refusals.progress),
  refuse(watching.setProgress, refusals.setProgress),
  refuse(watching.setWatched, refusals.watched),
  refuse(watching.history, refusals.history),
] as const;

/** What only Nebula has. */
export const nebulaLive = [
  refuse(getChannel, refusals.channel),
  refuse(listChannelVideos, refusals.channelVideos),
  refuse(listVideos, refusals.videos),
  refuse(getVideo, refusals.video),
  refuse(searchVideos, refusals.search),
  refuse(listCategories, refusals.categories),
  refuse(getMembership, refusals.membership),
] as const;

/**
 * Changing the membership spends money, and nothing serves its route: it refuses with NotOffered
 * at once, naming the route, before anything is asked of approval-gate, so no allow is spent.
 */
export const changeMembershipLive = implement(
  changeMembership,
  refusing(
    changeMembership,
    () =>
      new NotOffered({
        capability: refusals.membershipChange.capability,
        reason: reasonFor(refusals.membershipChange),
        route: ROUTE,
        service: "nebula",
      }),
    (input) => refusedFields(input, refusals.membershipChange)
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
  const whose = `the Nebula membership of ${account === undefined ? "the default account" : `account ${account}`}`;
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

/**
 * Following or unfollowing is seen by the creator, and nothing serves its route: it refuses with
 * NotOffered at once, naming the route, before anything is asked of approval-gate.
 */
export const setFollowingLive = implement(
  setFollowing,
  refusing(
    setFollowing,
    () =>
      new NotOffered({
        capability: refusals.follow.capability,
        reason: reasonFor(refusals.follow),
        route: ROUTE,
        service: "nebula",
      }),
    (input) => refusedFields(input, refusals.follow)
  )
);

/** What the person approving a follow or an unfollow reads: what, which channel, which account. */
export const describeFollowingLive = implementDescription(
  describeFollowing,
  ({ account, channel, following }: typeof setFollowing.input.Type) =>
    `${following ? "Follow" : "Stop following"} the Nebula channel ${channel} as ${account === undefined ? "the default account" : `account ${account}`}`
);

/** What acts in the person's name where others see it: following or unfollowing a creator. */
export const sendingLive = [setFollowingLive] as const;

/** Everything that moves the person's money: one class, whatever it is. */
export const moneyLive = [changeMembershipLive] as const;

/**
 * What moves money, served behind the rules' guard: each call asks the rules first, and a call they
 * hold never runs. One they let through refuses with NotOffered, whatever approval-gate decided,
 * and spends no allow (tests/approval.test.ts).
 */
export const spending = serve(...moneyLive).pipe(Layer.provide(guard()));

/** What acts where others see it, served behind the rules' guard the same way. */
export const sending = serve(...sendingLive).pipe(Layer.provide(guard()));
