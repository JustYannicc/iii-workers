/* oxlint-disable no-redeclare -- a schema and its type share a name. */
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

/** What any dropout function may fail with: the watching layer's own failures. */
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

// The contracts Dropout serves behind the watching layer (src/functions.ts implements them), each
// exported by name so the registry and check:worker see them as dropout's own.
const watching = backendContracts("dropout");
export const watchingVersion = watching.version;
export const watchingLists = defineFunction({
  ...watching.lists,
  description:
    "My List and Continue Watching for the selected Dropout account. Both are read-only. Names them without opening Dropout, so only reading a list tells whether the session still works.",
});
export const watchingListItems = defineFunction({
  ...watching.listItems,
  description:
    "Read my-list or continue-watching in Dropout order. Pass next_cursor for more.",
});
export const watchingAddToList = defineFunction({
  ...watching.addToList,
  description: "Adding items to My List is not implemented.",
  refuses: "Adding items to My List is not implemented.",
});
export const watchingRemoveFromList = defineFunction({
  ...watching.removeFromList,
  description: "Removing items from My List is not implemented.",
  refuses: "Removing items from My List is not implemented.",
});
export const watchingSubscriptions = watching.subscriptions;
export const watchingReleases = watching.releases;
export const watchingProgress = watching.progress;
export const watchingSetProgress = defineFunction({
  ...watching.setProgress,
  description: "Changing playback progress is not implemented.",
  refuses: "Changing playback progress is not implemented.",
});
export const watchingSetWatched = defineFunction({
  ...watching.setWatched,
  description: "Dropout has no control for marking a video watched.",
  refuses: "Dropout has no control for marking a video watched.",
});
export const watchingHistory = watching.history;

const account = optional(
  Schema.NonEmptyString,
  "The connected Dropout account's name; the default account unless given."
);
const cursor = optional(Schema.String, "next_cursor from the previous page.");

const leftOut = optional(
  Schema.Int,
  "How many more the pages read hold that are left out, because web-sessions withheld their link or title. Absent when none."
);

/** Said in every description below, so a caller reading only the function list knows. */
const PUBLIC =
  " Reads Dropout's public pages as a visitor, so it needs no account and no sign-in.";

const SeriesRef = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/u)
).annotate({
  description:
    "The series' slug, the last part of its page's address, such as game-changer.",
});

export const listSeries = defineFunction({
  title: "List series",
  description: `Dropout's series in its own order, each as a show with a link to it, a page at a time.${PUBLIC} left_out counts those whose link could not be read.`,
  error: ProviderFailure,
  id: "dropout::series::list",
  input: Schema.Struct({ cursor }),
  output: Schema.Struct({
    items: Schema.Array(Item),
    left_out: leftOut,
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const getSeries = defineFunction({
  title: "Show a series",
  description: `One Dropout series with what it says about itself and its seasons, newest season last.${PUBLIC} A series Dropout does not have fails with not_found.`,
  error: ProviderFailure,
  id: "dropout::series::get",
  input: Schema.Struct({ series: SeriesRef }),
  output: Schema.Struct({
    description: optional(Schema.String, "What the series says about itself."),
    seasons: Schema.Array(Item).annotate({
      description:
        "Each season as an item of kind season, with its number under show.",
    }),
    series: Item,
  }),
  readOnly: true,
});

export const listEpisodes = defineFunction({
  title: "List a season's episodes",
  description: `What one season of a Dropout series holds, in the page's order. Episodes have kind episode and their number under show; the behind-the-scenes and other videos among them have kind video and no number.${PUBLIC} A series or season Dropout does not have fails with not_found.`,
  error: ProviderFailure,
  id: "dropout::episodes::list",
  input: Schema.Struct({
    cursor,
    season: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description: "The season's number, from 1.",
    }),
    series: SeriesRef,
  }),
  output: Schema.Struct({
    items: Schema.Array(Item),
    left_out: leftOut,
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const listProfiles = defineFunction({
  title: "List viewer profiles",
  description: `The viewer profiles on a Dropout account. Each keeps its own My List, Continue Watching and history; the dropout setting profiles says which one is the person's, per account. This read is not implemented and returns NotOffered.`,
  error: ProviderFailure,
  id: "dropout::profiles::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    profiles: Schema.Array(
      Schema.Struct({
        locked: optional(Schema.Boolean, "Whether a PIN guards it."),
        main: optional(
          Schema.Boolean,
          "Whether it is the account's main profile."
        ),
        name: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

export const searchVideos = defineFunction({
  title: "Search Dropout",
  description: `Searches Dropout's series and videos, as its own search does, in its order. No items means Dropout itself said there are no results.${PUBLIC}`,
  error: ProviderFailure,
  id: "dropout::videos::search",
  input: Schema.Struct({
    cursor: optional(
      Schema.String,
      "Leave it out: Dropout shows all its results on one page, and any cursor is refused."
    ),
    query: Schema.String.check(Schema.isPattern(/\S/u)).annotate({
      description:
        "What to look for, as a person types it into Dropout's search.",
    }),
  }),
  output: Schema.Struct({
    items: Schema.Array(Item),
    left_out: leftOut,
    next_cursor: Schema.Null.annotate({
      description: "Always null: there are no further pages.",
    }),
  }),
  readOnly: true,
});

/** The person's Dropout membership, as Dropout's own account page shows it. */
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
    description: "Where the person manages it in Dropout's own app.",
  }),
});
export type Membership = typeof Membership.Type;

const CHANGE_MEMBERSHIP = "dropout::membership::change";

/**
 * Spends the person's money (`onBehalf: "spends"`), so it runs only after the person approves
 * exactly this call in approval-gate (`person-approval`): keep it in the deployment's
 * `always_ask`. What it would charge is an argument, so the person approves how much too; its
 * describe function says what, from which account, and for how much.
 */
export const changeMembership = defineFunction({
  title: "Change your membership (not offered)",
  approvalDescribe: describeId({ id: CHANGE_MEMBERSHIP }),
  description: `Changes the person's Dropout membership: another plan, cancel at the end of the period, or resume a cancelled one. Membership changes are not implemented and return NotOffered before asking for approval.`,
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
        "What the membership costs each period after the change, as Dropout shows it, in cents of its currency: required with change_plan and resume, so the person approves the amount too."
      ),
      plan: optional(
        Schema.NonEmptyString,
        "The plan to move to, by the name Dropout shows; with change_plan."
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
