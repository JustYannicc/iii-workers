// The refusing functions: each fails with NotOffered, its reason and its route, and sends nothing
// to Google. refusals.contracts.ts says what each is for; the logs refuse the same way (logs.ts).
import { Effect } from "effect";
import { NotOffered } from "health/backend";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { implementDescription, refusing } from "person-approval";

import {
  cardioLoad,
  challenges,
  coaching,
  community,
  deleteAccount,
  deletePoints,
  describeCommunity,
  describeSendToFriends,
  describeSharing,
  editPoint,
  exportAll,
  friends,
  goals,
  listFood,
  readiness,
  REFUSALS,
  sendToFriends,
  setDevices,
  setSettings,
  setTimeZone,
  sharing,
  sleepProfile,
  sleepScore,
  snore,
  stress,
  watchChanges,
} from "./refusals.contracts.ts";
import type { Refusal } from "./refusals.contracts.ts";

/** A handler that puts `refused: <id>` on the wide event and fails with NotOffered. */
export const refuse = <I, O>(
  contract: FunctionSpec<I, O, NotOffered>,
  refusal: Pick<Refusal, "capability" | "id" | "reason" | "route">
) =>
  implement(contract, () =>
    Effect.gen(function* declining() {
      const log = yield* EvlogLogger;
      log.set({ refused: refusal.id });
      return yield* new NotOffered({
        capability: refusal.capability,
        provider: "google-health",
        reason: refusal.reason,
        route: refusal.route,
      });
    })
  );

/** The refusal a send answers, built from nothing but the refusal itself. */
const notOffered = (refusal: Refusal) =>
  new NotOffered({
    capability: refusal.capability,
    provider: "google-health",
    reason: refusal.reason,
    route: refusal.route,
  });

/** Whose account a send would have acted for, for the person approving it. */
const whose = (input: { readonly account?: string | undefined }) =>
  input.account === undefined
    ? "the default Google account"
    : `Google account ${input.account}`;

export const refusalsLive = [
  refuse(deleteAccount, REFUSALS.account),
  refuse(cardioLoad, REFUSALS.cardioLoad),
  refuse(challenges, REFUSALS.challenges),
  refuse(watchChanges, REFUSALS.changes),
  implement(
    community,
    refusing(community, () => notOffered(REFUSALS.community))
  ),
  refuse(deletePoints, REFUSALS.deletePoints),
  refuse(editPoint, REFUSALS.editPoint),
  refuse(exportAll, REFUSALS.export),
  refuse(friends, REFUSALS.friends),
  implement(
    sendToFriends,
    refusing(sendToFriends, () => notOffered(REFUSALS.friendsSend))
  ),
  refuse(setSettings, REFUSALS.settings),
  implement(
    sharing,
    refusing(sharing, () => notOffered(REFUSALS.sharing))
  ),
  refuse(sleepProfile, REFUSALS.sleepProfile),
  refuse(snore, REFUSALS.snore),
  refuse(coaching, REFUSALS.coaching),
  refuse(setDevices, REFUSALS.devices),
  refuse(listFood, REFUSALS.food),
  refuse(goals, REFUSALS.goals),
  refuse(readiness, REFUSALS.readiness),
  refuse(sleepScore, REFUSALS.sleepScore),
  refuse(stress, REFUSALS.stress),
  refuse(setTimeZone, REFUSALS.timeZone),
] as const;

/** What each send would do, in one line, for the person deciding: which account, to whom. */
export const describeSendsLive = [
  implementDescription(
    describeCommunity,
    (input) => `Post in the Google Health community as ${whose(input)}`
  ),
  implementDescription(
    describeSendToFriends,
    (input) =>
      `Cheer, message or invite a friend in Google Health as ${whose(input)}`
  ),
  implementDescription(
    describeSharing,
    (input) =>
      `Share the Google Health data of ${whose(input)} with someone else`
  ),
] as const;
