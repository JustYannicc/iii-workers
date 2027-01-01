// The worker's own functions: memberships and campaigns read from the person's identity; and
// posts and the other reads, which refuse with NotOffered; and the writes in the person's name,
// which refuse with NotOffered before asking approval-gate for anything (approval.ts).
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { refusing } from "person-approval";
import { NotOffered } from "watching/backend";

import {
  getNotificationSettings,
  listPaymentMethods,
  updateNotificationSettings,
} from "./account.ts";
import { describesLive, writesLive } from "./approval.ts";
import {
  listCampaigns,
  listMemberships,
  listPosts,
  UnexpectedAnswer,
} from "./contracts.ts";
import { readIdentity } from "./identity.ts";
import {
  listChats,
  listComments,
  listMessages,
  listNotifications,
  listPurchases,
  searchCreators,
} from "./reads.ts";
import { REFUSALS, POSTS, refuse } from "./refusals.ts";
import { service } from "./service.ts";
import { listBlocks } from "./social.ts";

export const listMembershipsLive = implement(
  listMemberships,
  ({ account, status }) =>
    Effect.gen(function* memberships() {
      const log = yield* EvlogLogger;
      const identity = yield* readIdentity(account);
      // Without the list, members Patreon sent along still answer; nothing at all is no empty list.
      if (
        !identity.listed &&
        identity.memberships.length + identity.skipped.length === 0
      ) {
        return yield* new UnexpectedAnswer({
          reason: "Patreon answered without a memberships list.",
          service: service.service.name,
        });
      }
      const wanted =
        status === undefined ? undefined : new Set<string | null>(status);
      const kept = identity.memberships.filter(
        ({ patron_status }) => wanted === undefined || wanted.has(patron_status)
      );
      log.set({ memberships: { kept: kept.length } });
      return { left_out: identity.skipped.length, memberships: kept };
    })
);

export const listCampaignsLive = implement(listCampaigns, ({ account }) =>
  // Campaigns need no tiers: asking without them is lighter and does not time out.
  Effect.gen(function* campaignsList() {
    const {
      campaigns,
      campaignsLeftOut: left_out,
      listed,
    } = yield* readIdentity(account, { tiers: false });
    // With nothing named at all, only an empty memberships list says that there are none.
    if (campaigns.length + left_out === 0 && !listed) {
      return yield* new UnexpectedAnswer({
        reason:
          "Patreon gave neither the memberships list nor any member or campaign.",
        service: service.service.name,
      });
    }
    (yield* EvlogLogger).set({
      campaigns: { count: campaigns.length, left_out },
    });
    return { campaigns, left_out };
  })
);

export const listPostsLive = refuse(listPosts, POSTS);

export const readsLive = [
  refuse(listComments, REFUSALS.comments),
  refuse(listMessages, REFUSALS.messages),
  refuse(listChats, REFUSALS.chats),
  refuse(listPurchases, REFUSALS.purchases),
  refuse(listNotifications, REFUSALS.notifications),
  refuse(searchCreators, REFUSALS.creators),
  refuse(listBlocks, REFUSALS.blocks),
  refuse(getNotificationSettings, REFUSALS.notificationSettings),
  refuse(listPaymentMethods, REFUSALS.paymentMethods),
] as const;

// Changing notification settings is a write outside the approval class: it reaches no one else,
// and refuses as every write does (`refuses`, person-approval's `refusing`).
export const notificationSettingsLive = implement(
  updateNotificationSettings,
  refusing(
    updateNotificationSettings,
    () =>
      new NotOffered({ ...REFUSALS.notificationSettings, service: service.id })
  )
);

export const functionsLive = [
  listMembershipsLive,
  listCampaignsLive,
  listPostsLive,
  ...readsLive,
  ...writesLive,
  notificationSettingsLive,
  ...describesLive,
] as const;
