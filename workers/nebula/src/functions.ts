// The handlers. Every one refuses with NotOffered: the person's Nebula is reached only through the
// signed-in web sessions route (src/plans.ts says why each refuses), so serving that route changes
// these handlers and never a contract or a caller.
import { Effect, Layer } from "effect";
import { EvlogLogger, guard, implement, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { backendContracts, versionLive } from "watching/backend";

import {
  changeMembership,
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
import type { Plan } from "./plans.ts";
import { plans, reasonFor, ROUTE } from "./plans.ts";
import { settings } from "./settings.ts";

const refuse = <I extends { readonly account?: string | undefined }, O>(
  contract: FunctionSpec<I, O, ProviderFailure>,
  plan: Plan
) =>
  implement(contract, (input) =>
    Effect.gen(function* refusing() {
      const log = yield* EvlogLogger;
      const { include_podcasts } = yield* settings.get;
      log.set({
        nebula: {
          ...(input.account === undefined ? {} : { account: input.account }),
          include_podcasts,
          refused: plan.capability,
        },
      });
      return yield* new NotOffered({
        capability: plan.capability,
        reason: reasonFor(plan),
        route: ROUTE,
        service: "nebula",
      });
    })
  );

const watching = backendContracts("nebula");

/** What the watching layer calls: every operation it has, and the contract's version, for Nebula. */
export const watchingLive = [
  versionLive("nebula"),
  refuse(watching.lists, plans.lists),
  refuse(watching.listItems, plans.listItems),
  refuse(watching.addToList, plans.listAdd),
  refuse(watching.removeFromList, plans.listRemove),
  refuse(watching.subscriptions, plans.subscriptions),
  refuse(watching.releases, plans.releases),
  refuse(watching.progress, plans.progress),
  refuse(watching.setProgress, plans.setProgress),
  refuse(watching.setWatched, plans.watched),
  refuse(watching.history, plans.history),
] as const;

/** What only Nebula has. */
export const nebulaLive = [
  refuse(getChannel, plans.channel),
  refuse(listChannelVideos, plans.channelVideos),
  refuse(setFollowing, plans.follow),
  refuse(listVideos, plans.videos),
  refuse(getVideo, plans.video),
  refuse(searchVideos, plans.search),
  refuse(listCategories, plans.categories),
  refuse(getMembership, plans.membership),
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
