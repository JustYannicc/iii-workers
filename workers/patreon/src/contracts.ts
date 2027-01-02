/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What only Patreon has, as the worker's own functions: a patron's memberships with their tiers
// and pledges, and the creators' campaigns behind them. The watching layer's operations are in
// watching.ts. Every function takes `account`, the name of a connected Patreon account; without
// it the default account is used.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { accountRemoved } from "removed-accounts/contract";
import { backendContracts } from "watching/backend";

import { POSTS } from "./refusals.ts";
import { service } from "./service.ts";
import {
  Campaign,
  cursor,
  Failure,
  limit,
  Membership,
  NextCursor,
  optional,
  PatreonId,
  PatronStatus,
  Post,
  Refusal,
  refusing,
} from "./shapes.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { NotOffered, NotPossible } from "watching/backend";
export {
  CAMPAIGN_SUMMARY,
  Campaign,
  Failure,
  Membership,
  PatreonId,
  PatronStatus,
  Post,
  Refusal,
  Tier,
} from "./shapes.ts";
export {
  ChatMessage,
  Comment,
  listChats,
  listComments,
  listMessages,
  listNotifications,
  listPurchases,
  Message,
  Notification,
  Purchase,
  searchCreators,
} from "./reads.ts";
export {
  APPROVAL_WRITES,
  buy,
  cancelMembership,
  changeTier,
  giftMembership,
  joinMembership,
  pay,
} from "./writes.ts";
export {
  Blocked,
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
export {
  choosePaymentMethod,
  getNotificationSettings,
  listPaymentMethods,
  NotificationSetting,
  PaymentMethod,
  updateNotificationSettings,
} from "./account.ts";
export {
  describeBlock,
  describeBuy,
  describeCancelMembership,
  describeChangeTier,
  describeChoosePaymentMethod,
  describeCreateComment,
  describeDeleteComment,
  describeGiftMembership,
  describeJoinMembership,
  describePay,
  describeSendChat,
  describeSendMessage,
  describeSetLike,
  describeUnblock,
  describeUpdateComment,
} from "./describe.ts";
export { NeedsPersonApproval } from "person-approval/contract";
export {
  Changed,
  MembershipChange,
  MembershipEvent,
  onMembership,
} from "./events.ts";

const { account } = service;

export const listMemberships = defineFunction({
  title: "List your memberships",
  description:
    "The person's Patreon memberships, to every creator they support or supported: tier, what they pay and when, status, and what they have paid in all.",
  error: Failure,
  id: "patreon::memberships::list",
  input: Schema.Struct({
    account,
    status: optional(
      Schema.Array(PatronStatus),
      "Only memberships in these states; every membership unless given. A membership that never paid (patron_status null) is kept only when this is left out."
    ),
  }),
  output: Schema.Struct({
    left_out: Schema.Int.annotate({
      description:
        "How many memberships Patreon listed without their details or a campaign with a page, counted before filtering by status.",
    }),
    memberships: Schema.Array(Membership),
  }),
  readOnly: true,
});

export const listCampaigns = defineFunction({
  title: "List the creators you support",
  description:
    "The campaigns of the creators the person is or was a member of on Patreon: name, page, what they make, how they charge, whether they offer a podcast feed. An answer with neither the memberships list nor any member or campaign fails with UnexpectedAnswer.",
  error: Failure,
  id: "patreon::campaigns::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    campaigns: Schema.Array(Campaign),
    left_out: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "How many campaigns may be missing: those Patreon gave no page address for, and the memberships it gave without saying whose they are.",
    }),
  }),
  readOnly: true,
});

export const listPosts = defineFunction({
  title: "List a creator's posts (not offered)",
  description: refusing(
    "A creator's posts that the person can see, newest first.",
    POSTS
  ),
  error: Refusal,
  id: "patreon::posts::list",
  input: Schema.Struct({
    account,
    campaign_id: PatreonId.annotate({
      description: "The creator's campaign, from patreon::memberships::list.",
    }),
    cursor,
    limit,
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    posts: Schema.Array(Post),
  }),
  readOnly: true,
});

// The contracts Patreon serves behind the watching layer (src/watching.ts implements them), each
// exported by name so the registry and check:worker see them as Patreon's own.
const watching = backendContracts("patreon");
export const watchingVersion = watching.version;
export const watchingLists = watching.lists;
export const watchingListItems = watching.listItems;
export const watchingAddToList = watching.addToList;
export const watchingRemoveFromList = watching.removeFromList;
export const watchingSubscriptions = watching.subscriptions;
export const watchingReleases = watching.releases;
export const watchingProgress = watching.progress;
export const watchingSetProgress = watching.setProgress;
export const watchingSetWatched = watching.setWatched;
export const watchingHistory = watching.history;

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("patreon");
