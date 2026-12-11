// The worker's own functions: memberships and campaigns read from the person's identity; and
// posts, the other reads and every write in the person's name, which refuse with NotOffered.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  choosePaymentMethod,
  getNotificationSettings,
  listPaymentMethods,
  updateNotificationSettings,
} from "./account.ts";
import { listCampaigns, listMemberships, listPosts } from "./contracts.ts";
import { readIdentity } from "./identity.ts";
import {
  checkPosts,
  listChats,
  listComments,
  listMessages,
  listNotifications,
  listPurchases,
  searchCreators,
} from "./reads.ts";
import { REFUSALS, POSTS, refuse } from "./refusals.ts";
import {
  block,
  createComment,
  deleteComment,
  listBlocks,
  sendChat,
  sendMessage,
  setLike,
  unblock,
  updateComment,
} from "./social.ts";
import {
  buy,
  cancelMembership,
  changeTier,
  giftMembership,
  joinMembership,
  pay,
} from "./writes.ts";

export const listMembershipsLive = implement(
  listMemberships,
  ({ account, status }) =>
    Effect.gen(function* memberships() {
      const log = yield* EvlogLogger;
      const identity = yield* readIdentity(account);
      const wanted =
        status === undefined ? undefined : new Set<string | null>(status);
      const kept = identity.memberships.filter(
        ({ patron_status }) => wanted === undefined || wanted.has(patron_status)
      );
      log.set({ memberships: { kept: kept.length } });
      return { memberships: kept };
    })
);

export const listCampaignsLive = implement(listCampaigns, ({ account }) =>
  // Campaigns need no tiers: asking without them is lighter and does not time out.
  Effect.map(readIdentity(account, { tiers: false }), ({ campaigns }) => ({
    campaigns,
  }))
);

export const listPostsLive = refuse(listPosts, POSTS);

export const readsLive = [
  refuse(listComments, REFUSALS.comments),
  refuse(listMessages, REFUSALS.messages),
  refuse(listChats, REFUSALS.chats),
  refuse(listPurchases, REFUSALS.purchases),
  refuse(listNotifications, REFUSALS.notifications),
  refuse(searchCreators, REFUSALS.creators),
  refuse(checkPosts, REFUSALS.postsCheck),
  refuse(listBlocks, REFUSALS.blocks),
  refuse(getNotificationSettings, REFUSALS.notificationSettings),
  refuse(listPaymentMethods, REFUSALS.paymentMethods),
] as const;

// Each refuses whatever the rules answered: none can be done through Patreon's API.
export const writesLive = [
  refuse(joinMembership, REFUSALS.join),
  refuse(changeTier, REFUSALS.changeTier),
  refuse(cancelMembership, REFUSALS.cancel),
  refuse(pay, REFUSALS.pay),
  refuse(buy, REFUSALS.buy),
  refuse(giftMembership, REFUSALS.gift),
  refuse(choosePaymentMethod, REFUSALS.paymentMethod),
  refuse(createComment, REFUSALS.comment),
  refuse(updateComment, REFUSALS.commentChange),
  refuse(deleteComment, REFUSALS.commentChange),
  refuse(setLike, REFUSALS.like),
  refuse(sendMessage, REFUSALS.message),
  refuse(sendChat, REFUSALS.chat),
  refuse(block, REFUSALS.block),
  refuse(unblock, REFUSALS.block),
  refuse(updateNotificationSettings, REFUSALS.notificationSettings),
] as const;

export const functionsLive = [
  listMembershipsLive,
  listCampaignsLive,
  listPostsLive,
  ...readsLive,
  ...writesLive,
] as const;
