/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The watch history's functions: plays kept in the engine's database, written by every service,
// read and corrected here, and raised as watching::on-watch.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import {
  approvalLine,
  asked,
  cutNameSized,
  line,
  moment,
  takesOnly,
} from "person-approval/line";

import {
  HistoryUnavailable,
  NoProvider,
  NoSuchPlay,
  NotThatPlay,
} from "./errors.ts";
import {
  Began,
  Fraction,
  Instant,
  Intent,
  Item,
  ItemId,
  NextCursor,
  NotOffered,
  NotPossible,
  optional,
  Play,
  Problem,
  Seconds,
  ServiceFailed,
  ServiceId,
} from "./shapes.ts";

const account = optional(
  Schema.NonEmptyString,
  "The connected account's name; the service's default account unless given."
);
const limit = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
  "Most to return, 50 unless given."
);

export const Source = Schema.Literals(["live", "import", "manual"]);

/** What a person can correct in a play, and no later report changes then. */
export const Correctable = Schema.Literals([
  "at",
  "started_at",
  "finished",
  "position_seconds",
  "item",
  "began",
  "intent",
]);

/** One play as the history keeps it. */
export const WatchEvent = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  at: Instant.annotate({
    description: "When it was last seen moving, or ended.",
  }),
  began: Schema.optionalKey(Began),
  corrected: Schema.Boolean.annotate({
    description:
      "True once a person changed it with watching::history::correct.",
  }),
  corrected_fields: optional(
    Schema.Array(Correctable),
    "What the person said themselves: began or intent among them, and absent above, means that nobody can tell."
  ),
  device: Schema.optionalKey(Schema.String),
  finished: Schema.Boolean,
  fraction: Schema.optionalKey(Fraction),
  id: Schema.String.annotate({ description: "The history's id for the play." }),
  intent: Schema.optionalKey(Intent),
  item: Item,
  key: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
  position_seconds: Schema.optionalKey(Seconds),
  service: ServiceId,
  source: Source,
  started_at: Instant,
  viewer: Schema.optionalKey(Schema.String),
});
export type WatchEvent = typeof WatchEvent.Type;

export const Change = Schema.Literals([
  "started",
  "progress",
  "finished",
  "unchanged",
  "corrected",
  "forgotten",
]);
export type Change = typeof Change.Type;

export const WatchChange = Schema.Struct({ change: Change, event: WatchEvent });
export type WatchChange = typeof WatchChange.Type;

export const record = defineFunction({
  title: "Add to your watch history",
  description:
    "Keeps one play in the person's watch history, or moves on a play already kept: the same key, or the same item within the merge window, updates it. Services call it as plays happen.",
  error: HistoryUnavailable,
  id: "watching::history::record",
  input: Schema.Struct({
    ...Play.fields,
    account: optional(Schema.String, "The account the play was on."),
    source: optional(
      Source,
      "live unless given; import for plays read back from a service's own history."
    ),
  }),
  onBehalf: "nobody_else",
  output: WatchChange,
});

/** A next_cursor of watching::history::list: the last row's time and id. */
const HistoryCursor = Schema.String.check(
  Schema.makeFilter((value: string) => {
    const [ms, id] = Buffer.from(value, "base64url")
      .toString("utf-8")
      .split("\n");
    return (
      (Number.isSafeInteger(Number(ms)) && id !== undefined && id !== "") ||
      "a next_cursor from a previous page"
    );
  })
);

export const listHistory = defineFunction({
  title: "Show your watch history",
  description:
    "The person's watch history across every service, newest first, filtered by service, item, time, whether it was finished and whether the person meant it.",
  error: HistoryUnavailable,
  id: "watching::history::list",
  input: Schema.Struct({
    cursor: optional(HistoryCursor, "next_cursor from the previous page."),
    finished: optional(
      Schema.Boolean,
      "Only finished plays, or only unfinished ones."
    ),
    account: optional(
      Schema.NonEmptyString,
      "Only plays on this connected account; with service and item_id, one thing exactly."
    ),
    item_id: optional(
      ItemId,
      "Only plays of this item; give service, and account where the service has several, too."
    ),
    intent: optional(
      Schema.Literals([...Intent.literals, "unknown"]),
      "Only plays the person meant, only those that ran along, or only those nobody has said it of yet."
    ),
    limit,
    service: optional(ServiceId, "Only this service."),
    since: optional(Instant, "Only plays at or after this time."),
    until: optional(Instant, "Only plays before this time."),
    viewer: optional(
      Schema.String,
      "Only plays of this viewer, on a service several people share."
    ),
  }),
  output: Schema.Struct({
    events: Schema.Array(WatchEvent),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const getPlay = defineFunction({
  title: "Show one thing you watched",
  description: "One play from the watch history.",
  error: Schema.Union([NoSuchPlay, HistoryUnavailable]),
  id: "watching::history::get",
  input: Schema.Struct({ id: Schema.String }),
  output: WatchEvent,
  readOnly: true,
});

export const correct = defineFunction({
  title: "Correct your watch history",
  description:
    "Corrects a play in the watch history: its times, position, whether it was finished, what it was, how it began, whether they meant to, or a note. The service itself is not changed.",
  error: Schema.Union([NoSuchPlay, HistoryUnavailable]),
  id: "watching::history::correct",
  input: Schema.Struct({
    at: optional(Instant, "When it ended or was last seen."),
    began: optional(
      Schema.NullOr(Began),
      "How it began; null when nobody can say."
    ),
    finished: optional(Schema.Boolean, "Whether it was watched to the end."),
    id: Schema.String,
    intent: optional(
      Schema.NullOr(Intent),
      "Whether the person meant to; null when they cannot say. It stands over every guess."
    ),
    item: optional(
      Item,
      "What it really was, when the service named the wrong thing."
    ),
    note: optional(
      Schema.NullOr(Schema.String),
      "A note of the person's own; null removes it."
    ),
    position_seconds: optional(Seconds, "Where it stopped."),
    started_at: optional(Instant, "When it began."),
  }),
  onBehalf: "nobody_else",
  output: WatchEvent,
});

const FORGET = "watching::history::forget";

/** The input of the change, held to the line the person reads. */
export const forgetting = asked(
  Schema.Struct({
    id: Schema.String,
    started_at_now: Instant.annotate({
      description:
        "When it began, started_at of watching::history::get. The person approving reads it, and nothing changes when it is another.",
    }),
    title_now: Schema.String.annotate({
      description:
        "What was played, item.title of watching::history::get. The person approving reads it, and nothing changes when it is another.",
    }),
  }),
  ({ started_at_now, title_now }) =>
    approvalLine(
      line`Take ${cutNameSized(title_now)}, begun ${moment(started_at_now)}, out of your watch history for good; reading the service's history again does not bring it back`
    )
);

// Nothing here brings a forgotten play back, an import of the service's history included, so it
// asks as a deletion for good, though its row stays on disk.
export const forget = defineFunction({
  title: "Delete something from your history",
  approvalDescribe: describeId({ id: FORGET }),
  description:
    "Takes a play out of the watch history for good, on the person's approval of exactly this call, which names it. It stays forgotten: an import of the service's history does not bring it back, nor does this worker.",
  error: Schema.Union([
    NeedsPersonApproval,
    NoSuchPlay,
    NotThatPlay,
    HistoryUnavailable,
  ]),
  id: FORGET,
  input: forgetting.input,
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ id: Schema.String }),
});

/** What the person approving it reads; approval-gate calls it. It changes nothing. */
export const describeForget = describeContract({
  ...forget,
  input: forgetting.described,
});

export const importHistory = defineFunction({
  title: "Bring in a service's own history",
  description:
    "Reads a service's own history of the person's plays, in the service's order, and keeps each in the watch history, without doubling plays already kept or bringing back forgotten ones. Everything was read when next_cursor is null, but for what problems names.",
  error: Schema.Union([
    NotOffered,
    NotPossible,
    ServiceFailed,
    NoProvider,
    HistoryUnavailable,
  ]),
  id: "watching::history::import",
  input: takesOnly(
    Schema.Struct({
      account,
      cursor: optional(
        Schema.String,
        "next_cursor of the last import, to read on where it stopped, with the same service, account and since."
      ),
      most: optional(
        Schema.Int.check(Schema.isBetween({ maximum: 100_000, minimum: 1 })),
        "Stop after this many plays, 1000 unless given; next_cursor then says where to read on."
      ),
      service: ServiceId,
      since: optional(
        Instant,
        "Only plays at or after this time; everything the service keeps unless given."
      ),
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    forgotten: Schema.Int.annotate({
      description: "Plays left out because they were forgotten.",
    }),
    next_cursor: Schema.NullOr(Schema.String).annotate({
      description:
        "Where this import stopped while the service has more plays: pass it back as cursor to bring those in too. Null when nothing is left to read.",
    }),
    problems: Schema.Array(Problem).annotate({
      description:
        "What the service could not give of its history, and why; the plays counted here are kept.",
    }),
    read: Schema.Int,
    recorded: Schema.Int.annotate({
      description: "Plays kept for the first time.",
    }),
    updated: Schema.Int,
  }),
});

export const onWatch = defineFunction({
  description:
    "Raised at most once for each change to the watch history: a play started, moved, finished, was corrected or forgotten. A new guess at how it began or whether it was meant is kept without it. Observe it; never call it.",
  id: "watching::on-watch",
  input: WatchChange,
  output: WatchChange,
  private: true,
});
