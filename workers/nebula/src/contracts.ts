/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What nebula offers. Two halves:
//  - the watching layer's operations for Nebula (`nebula::watching::…`, internal, found by id):
//    the person's lists, who they follow, what is new, progress and history;
//  - what only Nebula has: its creators' channels, following one, its catalogue of videos with
//    Nebula Originals, Plus and First, search, and the person's membership.
// The Library reads use the signed-in site. Other operations return NotOffered.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";
import {
  backendContracts,
  Instant,
  Item,
  NotOffered,
  NotPossible,
  ServiceFailed,
} from "watching/backend";

export { NotOffered, NotPossible, ServiceFailed } from "watching/backend";
export { NeedsPersonApproval } from "person-approval/contract";

/** What any nebula function may fail with: the watching layer's own failures. */
export const ProviderFailure = Schema.Union([
  NotOffered,
  NotPossible,
  ServiceFailed,
]);
export type ProviderFailure = typeof ProviderFailure.Type;

const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

const NextCursor = Schema.NullOr(Schema.String).annotate({
  description: "Pass back as cursor for the next page; null on the last page.",
});

// The contracts Nebula serves behind the watching layer (src/functions.ts implements them), each
// exported by name so the registry and check:worker see them as nebula's own.
const watching = backendContracts("nebula");
export const watchingVersion = watching.version;
export const watchingLists = {
  ...watching.lists,
  description: "The read-only lists available in this Nebula Library.",
};
export const watchingListItems = {
  ...watching.listItems,
  description: "Loaded Nebula Library cards with direct links, in page order.",
};
export const watchingAddToList = {
  ...watching.addToList,
  description: "Adding to Nebula lists is unavailable. Use Nebula directly.",
  refuses: "Adding to Nebula lists is not implemented.",
};
export const watchingRemoveFromList = {
  ...watching.removeFromList,
  description:
    "Removing from Nebula lists is unavailable. Use Nebula directly.",
  refuses: "Removing from Nebula lists is not implemented.",
};
export const watchingSubscriptions = {
  ...watching.subscriptions,
  description:
    "Followed channels and optional podcasts with direct links in this Nebula Library.",
};
export const watchingReleases = watching.releases;
export const watchingProgress = watching.progress;
export const watchingSetProgress = {
  ...watching.setProgress,
  description: "Saving progress is unavailable. Use Nebula directly.",
  refuses: "Saving progress is not implemented.",
};
export const watchingSetWatched = {
  ...watching.setWatched,
  description: "Changing watched status is unavailable. Use Nebula directly.",
  refuses: "Changing watched status is not implemented.",
};
export const watchingHistory = watching.history;

const account = optional(
  Schema.NonEmptyString,
  "The connected Nebula account's name; the default account unless given."
);
const cursor = optional(Schema.String, "next_cursor from the previous page.");
const limit = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })),
  "Most to return, 24 unless given."
);

export const ChannelKind = Schema.Literals([
  "video",
  "podcast",
  "class",
]).annotate({
  description: "A creator's video channel, a podcast, or a class of lessons.",
});

export const Exclusivity = Schema.Literals([
  "original",
  "plus",
  "first",
]).annotate({
  description:
    "Nebula's own labels: original for a Nebula Original, plus for Nebula Plus, first for Nebula First.",
});

/** Said in every description below, so a caller reading only the function list knows. */
const WAITS = " This operation is not implemented and returns NotOffered.";

const ChannelRef = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]+$/u)
).annotate({
  description:
    "The channel's slug, the last part of its page's address; the id of every returned item's channel.",
});

/** A creator's channel, podcast or class on Nebula, named by its slug. */
export const Channel = Schema.Struct({
  avatar: optional(Schema.String, "The channel's picture, as an address."),
  description: optional(Schema.String, "What the channel says about itself."),
  exclusivity: optional(
    Schema.Array(Exclusivity),
    "What of it is only on Nebula."
  ),
  following: optional(Schema.Boolean, "Whether the person follows it."),
  genre: optional(Schema.String, "Nebula's category for it."),
  kind: ChannelKind,
  links: optional(
    Schema.Array(Schema.Struct({ title: Schema.String, url: Schema.String })),
    "The creator's links elsewhere: website, Patreon, merch, social."
  ),
  slug: Schema.NonEmptyString,
  title: Schema.String,
  url: Schema.String.annotate({ description: "The channel's page." }),
});
export type Channel = typeof Channel.Type;

export const getChannel = defineFunction({
  title: "Show a creator's channel",
  description: `A creator's channel, podcast or class on Nebula: about, category, what is only on Nebula, their links elsewhere.${WAITS}`,
  error: ProviderFailure,
  id: "nebula::channels::get",
  input: Schema.Struct({ account, channel: ChannelRef }),
  output: Channel,
  readOnly: true,
});

export const listChannelVideos = defineFunction({
  title: "List a creator's videos",
  description: `A creator's videos on Nebula or a podcast's episodes, newest first, or a class's lessons in course order.${WAITS}`,
  error: ProviderFailure,
  id: "nebula::channel-videos::list",
  input: Schema.Struct({
    account,
    channel: ChannelRef,
    cursor,
    exclusivity: optional(
      Schema.Array(Exclusivity),
      "Only videos that are one of these; all of them unless given. For video channels."
    ),
    limit,
  }),
  output: Schema.Struct({ items: Schema.Array(Item), next_cursor: NextCursor }),
  readOnly: true,
});

const SET_FOLLOWING = "nebula::following::set";

/**
 * Follows or unfollows as the person, which the creator may see (`onBehalf: "sends"`), so it runs
 * only after the person approves exactly this call in approval-gate (`person-approval`): keep it in
 * the deployment's `always_ask`. The write is not implemented, so it refuses (`refuses`); its describe
 * function says what, which channel and from which account.
 */
export const setFollowing = defineFunction({
  title: "Follow a creator (not offered)",
  approvalDescribe: describeId({ id: SET_FOLLOWING }),
  description: `Follows or unfollows a creator's channel or podcast on Nebula, as the person, which the creator may see. Their new videos then show in what is new.${WAITS}`,
  error: Schema.Union([
    NotOffered,
    NotPossible,
    ServiceFailed,
    NeedsPersonApproval,
  ]),
  guard: {
    facts: ({ account: name }) => ({
      ...(name === undefined ? {} : { account: name }),
      effect: "write",
    }),
  },
  id: SET_FOLLOWING,
  input: takesOnly(
    Schema.Struct({
      account,
      channel: ChannelRef,
      following: Schema.Boolean.annotate({
        description: "true to follow, false to stop following.",
      }),
    })
  ),
  onBehalf: "sends",
  output: Schema.Struct({}),
  refuses: "Following and unfollowing are not implemented.",
});

/** What the person approving a follow or an unfollow reads; approval-gate calls it. It changes nothing. */
export const describeFollowing = describeContract(setFollowing);

export const listVideos = defineFunction({
  title: "Browse videos",
  description: `Nebula's catalogue of videos, newest first: everything, one category, or only Nebula Originals, Plus or First.${WAITS}`,
  error: ProviderFailure,
  id: "nebula::videos::list",
  input: Schema.Struct({
    account,
    category: optional(
      Schema.NonEmptyString,
      "A category's slug, from nebula::categories::list."
    ),
    cursor,
    exclusivity: optional(
      Schema.Array(Exclusivity),
      'Only videos that are one of these, such as ["original"] for Nebula Originals.'
    ),
    limit,
    oldest_first: optional(Schema.Boolean, "Oldest first instead."),
    unwatched: optional(
      Schema.Boolean,
      "Only what the person has not started."
    ),
  }),
  output: Schema.Struct({ items: Schema.Array(Item), next_cursor: NextCursor }),
  readOnly: true,
});

export const getVideo = defineFunction({
  title: "Show a video",
  description: `One Nebula video, by its slug or id.${WAITS}`,
  error: ProviderFailure,
  id: "nebula::videos::get",
  input: Schema.Struct({
    account,
    video: Schema.String.check(
      Schema.isPattern(/^[A-Za-z0-9_:.-]+$/u)
    ).annotate({
      description:
        "The video's slug, the last part of its page's address, or the id a function gave for it.",
    }),
  }),
  output: Schema.Struct({
    description: optional(Schema.String, "What the video says about itself."),
    exclusivity: optional(
      Schema.Array(Exclusivity),
      "What makes it Nebula's own."
    ),
    item: Item,
  }),
  readOnly: true,
});

export const listCategories = defineFunction({
  title: "List categories",
  description: `Nebula's categories, each saying whether it holds video channels, podcasts or both; nebula::videos::list takes those that hold video channels.${WAITS}`,
  error: ProviderFailure,
  id: "nebula::categories::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    categories: Schema.Array(
      Schema.Struct({
        kinds: Schema.Array(Schema.Literals(["video", "podcast"])).annotate({
          description: "Whether it holds video channels, podcasts, or both.",
        }),
        slug: Schema.NonEmptyString,
        title: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

export const searchVideos = defineFunction({
  title: "Search Nebula",
  description: `Searches Nebula: its videos, and the channels, podcasts and classes that match.${WAITS}`,
  error: ProviderFailure,
  id: "nebula::videos::search",
  input: Schema.Struct({
    account,
    cursor,
    limit,
    query: Schema.NonEmptyString.annotate({
      description:
        "What to look for, as a person types it into Nebula's search.",
    }),
  }),
  output: Schema.Struct({
    channels: Schema.Array(Channel),
    items: Schema.Array(Item),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

/** The person's paid Nebula membership, as Nebula's own account page shows it. */
export const Membership = Schema.Struct({
  active: Schema.Boolean.annotate({
    description: "Whether the membership is paid up now.",
  }),
  ends_at: optional(
    Instant,
    "When a cancelled membership stops; absent while it renews."
  ),
  plan: optional(Schema.String, "The plan's name, such as monthly or annual."),
  renews_at: optional(Instant, "When it is charged next."),
  url: Schema.String.annotate({
    description: "Where the person manages it in Nebula's own app.",
  }),
});
export type Membership = typeof Membership.Type;

export const getMembership = defineFunction({
  title: "Show your membership",
  description: `The person's Nebula membership: whether it is active, its plan, when it renews or ends.${WAITS}`,
  error: ProviderFailure,
  id: "nebula::membership::get",
  input: Schema.Struct({ account }),
  output: Membership,
  readOnly: true,
});

const CHANGE_MEMBERSHIP = "nebula::membership::change";

/**
 * Spends the person's money (`onBehalf: "spends"`), so it runs only after the person approves
 * exactly this call in approval-gate (`person-approval`): keep it in the deployment's
 * `always_ask`. What it would charge is an argument, so the person approves how much too; its
 * describe function says what, from which account, and for how much.
 */
export const changeMembership = defineFunction({
  title: "Change your membership (not offered)",
  approvalDescribe: describeId({ id: CHANGE_MEMBERSHIP }),
  description: `Changes the person's Nebula membership: another plan, cancel at the end of the period, or resume a cancelled one. It spends the person's money, and refuses with NotOffered before asking for approval.`,
  error: Schema.Union([
    NotOffered,
    NotPossible,
    ServiceFailed,
    NeedsPersonApproval,
  ]),
  guard: {
    facts: ({ account: name }) => ({
      ...(name === undefined ? {} : { account: name }),
      effect: "write",
    }),
  },
  id: CHANGE_MEMBERSHIP,
  input: takesOnly(
    Schema.Struct({
      account,
      action: Schema.Literals(["change_plan", "cancel", "resume"]).annotate({
        description:
          "change_plan moves to plan; cancel stops it at the end of the period; resume undoes a cancel before then.",
      }),
      charge: optional(
        Schema.Struct({
          cents: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
          currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/u)),
        }),
        "What the membership costs each period after the change, as Nebula shows it, in cents of its currency: required with change_plan and resume, so the person approves the amount too."
      ),
      plan: optional(
        Schema.NonEmptyString,
        "The plan to move to, by the name Nebula shows; with change_plan."
      ),
    })
  ).check(
    Schema.makeFilter(
      ({ action, charge, plan }) =>
        action === "cancel" ||
        (charge !== undefined && (action === "resume" || plan !== undefined)) ||
        "change_plan takes plan and charge, and resume takes charge: the person approves what it costs"
    )
  ),
  onBehalf: "spends",
  refuses: "Membership changes are not implemented.",
  output: Membership,
});

/** What the person approving a membership change reads; approval-gate calls it. It changes nothing. */
export const describeMembershipChange = describeContract(changeMembership);
