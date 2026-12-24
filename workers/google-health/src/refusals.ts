// The refusing functions: each fails with NotOffered, its reason and its route, and sends nothing
// to Google. refusals.contracts.ts says what each is for; the logs refuse the same way (logs.ts).
// A write or a send says why in its contract (`refuses`) and is served by person-approval's
// `refusing`; a read takes no `refuses`, and `refuse` serves it.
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
  describeDeleteAccount,
  describeDeletePoints,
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

/** A read's handler: it puts `refused: <id>` on the wide event and fails with NotOffered. */
const refuse = <I, O>(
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

/** The refusal a write or a send answers, built from nothing but the refusal itself. */
const notOffered = (refusal: Refusal) =>
  new NotOffered({
    capability: refusal.capability,
    provider: "google-health",
    reason: refusal.reason,
    route: refusal.route,
  });

/** Whose account a call would have acted for, for the person approving it. */
const whose = (input: { readonly account?: string | undefined }) =>
  input.account === undefined
    ? "the default Google account"
    : `Google account ${input.account}`;

export const refusalsLive = [
  implement(
    deleteAccount,
    refusing(deleteAccount, () => notOffered(REFUSALS.account))
  ),
  refuse(cardioLoad, REFUSALS.cardioLoad),
  refuse(challenges, REFUSALS.challenges),
  implement(
    watchChanges,
    refusing(watchChanges, () => notOffered(REFUSALS.changes))
  ),
  implement(
    community,
    refusing(community, () => notOffered(REFUSALS.community))
  ),
  implement(
    deletePoints,
    refusing(deletePoints, () => notOffered(REFUSALS.deletePoints))
  ),
  implement(
    editPoint,
    refusing(editPoint, () => notOffered(REFUSALS.editPoint))
  ),
  implement(
    exportAll,
    refusing(exportAll, () => notOffered(REFUSALS.export))
  ),
  refuse(friends, REFUSALS.friends),
  implement(
    sendToFriends,
    refusing(sendToFriends, () => notOffered(REFUSALS.friendsSend))
  ),
  implement(
    setSettings,
    refusing(setSettings, () => notOffered(REFUSALS.settings))
  ),
  implement(
    sharing,
    refusing(sharing, () => notOffered(REFUSALS.sharing))
  ),
  refuse(sleepProfile, REFUSALS.sleepProfile),
  refuse(snore, REFUSALS.snore),
  refuse(coaching, REFUSALS.coaching),
  implement(
    setDevices,
    refusing(setDevices, () => notOffered(REFUSALS.devices))
  ),
  refuse(listFood, REFUSALS.food),
  implement(
    goals,
    refusing(goals, () => notOffered(REFUSALS.goals))
  ),
  refuse(readiness, REFUSALS.readiness),
  refuse(sleepScore, REFUSALS.sleepScore),
  refuse(stress, REFUSALS.stress),
  implement(
    setTimeZone,
    refusing(setTimeZone, () => notOffered(REFUSALS.timeZone))
  ),
] as const;

/** What each send would do, in one line, for the person deciding: which account, to whom. */
export const describeSendsLive = [
  implementDescription(
    describeDeleteAccount,
    (input) =>
      `Delete all Google Health data, or the account, of ${whose(input)} for good`
  ),
  implementDescription(
    describeDeletePoints,
    (input) => `Delete a logged point of ${whose(input)} for good`
  ),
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
