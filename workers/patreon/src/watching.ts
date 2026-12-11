// Patreon behind the watching layer: the ten `patreon::watching::…` operations the layer finds by
// id. What a patron's sign-in reaches through Patreon's API (memberships, as subscriptions) is
// served; what Patreon keeps only in its own app and site (posts, the Library's saved and
// recently played posts, where playback stopped) fails with NotOffered naming the signed-in web
// sessions route; marking a post watched, which Patreon has no way to do, fails with NotPossible.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import {
  backendContracts,
  providerFailures,
  ServiceFailed,
  versionLive,
} from "watching/backend";
import type { Subscription } from "watching/backend";

import { readIdentity } from "./identity.ts";
import { impossible, REFUSALS, refuse, WATCHED } from "./refusals.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import type { Membership } from "./shapes.ts";

const SERVICE = service.id;
export const watching = backendContracts(SERVICE);
const failures = providerFailures(SERVICE);

/** The name of the account a call reads through: the one named, or the default's. */
export const accountUsed = (account: string | undefined) =>
  account === undefined
    ? Effect.map(service.find(), (found) => found.account)
    : Effect.succeed(account);

/** A membership as the layer's subscription: to the creator, paid when it covers money today. */
export const subscriptionOf = (membership: Membership): Subscription => {
  const { campaign } = membership;
  const tier = membership.tiers
    ?.map(({ title }) => title)
    .filter((title) => title !== "")
    .join(", ");
  return {
    id: campaign.id,
    kind: "membership",
    name: campaign.name,
    paid: (membership.currently_entitled_amount_cents ?? 0) > 0,
    service: SERVICE,
    url: campaign.url,
    ...(membership.pledge_relationship_start === undefined
      ? {}
      : { since: membership.pledge_relationship_start }),
    ...(campaign.image_small_url === undefined
      ? {}
      : { thumbnail: campaign.image_small_url }),
    ...(tier === undefined || tier === "" ? {} : { tier }),
  };
};

export const subscriptionsLive = implement(
  watching.subscriptions,
  ({ account, cursor, limit }) =>
    Effect.gen(function* subscriptions() {
      const log = yield* EvlogLogger;
      const { former_are_subscriptions } = yield* settings.get;
      const start = cursor === undefined ? 0 : Number(cursor);
      if (!Number.isInteger(start) || start < 0) {
        return yield* new ServiceFailed({
          code: "refused",
          reason: `${cursor} is not a cursor this function gave.`,
          service: SERVICE,
        });
      }
      const { memberships } = yield* readIdentity(account).pipe(failures);
      // The account read through: the one named, or the name of the default.
      const used = yield* accountUsed(account).pipe(failures);
      const all = memberships
        .filter(
          ({ patron_status }) =>
            former_are_subscriptions || patron_status !== "former_patron"
        )
        .map(subscriptionOf)
        .toSorted((a, b) => a.name.localeCompare(b.name));
      const end = start + (limit ?? 50);
      log.set({
        watching: {
          function: watching.subscriptions.id,
          subscriptions: all.length,
        },
      });
      return {
        account: used,
        next_cursor: end < all.length ? String(end) : null,
        subscriptions: all.slice(start, end),
      };
    })
);

export const refusalsLive = [
  refuse(watching.releases, REFUSALS.releases),
  refuse(watching.lists, REFUSALS.lists),
  refuse(watching.listItems, REFUSALS.listItems),
  refuse(watching.addToList, REFUSALS.addToList),
  refuse(watching.removeFromList, REFUSALS.removeFromList),
  refuse(watching.progress, REFUSALS.progress),
  refuse(watching.setProgress, REFUSALS.setProgress),
  refuse(watching.history, REFUSALS.history),
  impossible(watching.setWatched, WATCHED),
] as const;

export const watchingLive = [
  versionLive(SERVICE),
  subscriptionsLive,
  ...refusalsLive,
] as const;
