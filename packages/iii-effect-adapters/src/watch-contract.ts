/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; three tagged errors read better in one module. */
// The contracts of a watch: one chat follows one thing (a task, a calendar event, an issue) until
// it is done. Four functions under one prefix, as iii's workers offer them: `on-event`, `watch`,
// `unwatch` and `watch-status`. watch.ts serves them.
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";
import type { WireSchema } from "iii-effect/contract";

export const WatchStatus = Schema.Literals([
  "active",
  "completed",
  "expired",
  "stopped",
]).annotate({
  description:
    "active while it looks; completed once the thing is done; expired at expires_at; stopped otherwise.",
});
export type WatchStatus = typeof WatchStatus.Type;

export const StoppedBecause = Schema.Literals([
  "done",
  "expired",
  "unwatched",
  "no_observer",
  "unreadable",
  "no_progress",
]).annotate({
  description:
    "Why the watch ended: the thing is done, expires_at passed, unwatch was called, nobody observed it for a while, it cannot be read any more (reading failed too often in a row, or its account was removed), or events in a row led nowhere.",
});
export type StoppedBecause = typeof StoppedBecause.Type;

export const WatchId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_.:-]{1,128}$/u)
).annotate({
  description:
    "The caller's own id for this watch: up to 128 letters, digits and _.:-. It stays with its thing, also after the watch has ended: another thing needs another id. Observe the event with it first, then call watch.",
});

const Instant = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u
  )
);

/** The `watch_id` belongs to a watch of something else, running or ended, or `expires_at` cannot be used. */
export class WatchRefused extends Schema.TaggedError<WatchRefused>()(
  "WatchRefused",
  { reason: Schema.String }
) {}

/** The service did not answer for the thing, or not in time, so no watch was started or refreshed. */
export class WatchUnreadable extends Schema.TaggedError<WatchUnreadable>()(
  "WatchUnreadable",
  { reason: Schema.String }
) {}

/**
 * No watch has this id: it was never started, or it ended more than a week ago. By its code iii's console
 * tells it from a watch that could not be read.
 */
export class WatchUnknown extends Schema.TaggedError<WatchUnknown>()(
  "WatchUnknown",
  {
    code: Schema.Literal("watch_not_found"),
    reason: Schema.String,
    watch_id: Schema.String,
  }
) {}
export const watchUnknown = (watch_id: string) =>
  new WatchUnknown({
    code: "watch_not_found",
    reason:
      "No watch has this watch_id: it was never started, or it ended more than a week ago.",
    watch_id,
  });

/** One change a watch found. */
export const WatchItem = Schema.Struct({
  event_id: Schema.String,
  kind: Schema.String,
});
export type WatchItem = typeof WatchItem.Type;

export const Health = Schema.Struct({
  failures: Schema.Int.annotate({
    description:
      "How many looks in a row found something it cannot read; the watch gives up after eight. A service that is down does not count.",
  }),
  last_error: Schema.optionalKey(Schema.String).annotate({
    description:
      "Why the last look found nothing, or why none is made: the service asked to be left alone.",
  }),
  observed: Schema.Boolean.annotate({
    description:
      "Whether anything observes this watch now. News waits while nothing does.",
  }),
});

/** What one look over the watches did, by watch_id. */
const LookReport = Schema.Struct({
  ended: Schema.Array(Schema.String),
  failed: Schema.Array(Schema.String),
  looked: Schema.Int,
  told: Schema.Array(Schema.String),
});
export type LookReport = typeof LookReport.Type;

export interface WatchContractOptions<Thing, Snapshot> {
  /** `<worker>::<thing>`, such as `todoist::task`. */
  readonly prefix: string;
  /** What names the thing, as `watch` takes it: its ids, or its link. */
  readonly thing: Schema.Codec<Thing, unknown>;
  /**
   * Its state as every answer and event carries it, with the ids that name it: never private text,
   * nor an id that is one (a shared calendar's is an email address).
   */
  readonly snapshot: WireSchema<Snapshot>;
  /** What a person would call it, for descriptions: "a Todoist task". */
  readonly called: string;
  /** When it is done, for descriptions: "completed or deleted". */
  readonly doneWhen: string;
  /** What `news` and `done` name, for descriptions: "moved, commented (by somebody else)". */
  readonly kinds: string;
  /** The function that reads it whole, for descriptions. */
  readonly readWith: string;
  /**
   * `takesOnly` from `person-approval/line`: a write refuses a field it does not take, by its name.
   * Handed over, since person-approval is built on connect, and connect on this package.
   */
  readonly takesOnly: <I>(struct: Schema.Codec<I, unknown>) => WireSchema<I>;
}

/** What `watching` needs to know of the contracts. */
export type WatchContract<Thing, Snapshot> = ReturnType<
  typeof defineWatch<Thing, Snapshot>
>;

/**
 * The contracts of a watch: the four a chat uses, and the look behind them. A worker's
 * src/contracts.ts exports each by a name of its own.
 */
export const defineWatch = <Thing, Snapshot>(
  options: WatchContractOptions<Thing, Snapshot>
) => {
  const {
    called,
    doneWhen,
    kinds,
    prefix,
    readWith,
    snapshot,
    takesOnly,
    thing,
  } = options;
  const Items = Schema.Array(
    Schema.Struct({
      event_id: Schema.String.annotate({
        description:
          "This change. The same wherever it is named again: act once per event_id.",
      }),
      kind: Schema.String.annotate({ description: `What happened: ${kinds}.` }),
    })
  );
  const Answer = Schema.Struct({
    expires_at: Schema.String,
    health: Health,
    snapshot,
    status: WatchStatus,
    stopped_because: Schema.optionalKey(StoppedBecause),
    thing,
    untold: Items.annotate({
      description:
        "What was found and no event has told, oldest first. In watch's answer it counts as told. In watch-status's it does not: an event may still bring it, with the same event_id.",
    }),
    watch_id: WatchId,
  });
  const Event = Schema.Struct({
    event_id: Schema.String.annotate({
      description:
        "This event. The same when it is delivered again: one can come twice.",
    }),
    final_event: Schema.Boolean.annotate({
      description: "True on the last event: the watch has ended.",
    }),
    items: Items.annotate({
      description:
        "Each change since the last event, oldest first. Empty when only the watch ended.",
    }),
    snapshot,
    stopped_because: Schema.optionalKey(StoppedBecause),
    watch_id: WatchId,
  });
  const ById = Schema.Struct({ watch_id: WatchId });
  const onEvent = defineFunction({
    description: `Called once per watch when ${called} it follows changed in a way to act on, with each change in items, and once when the watch ends by itself; stopped_because then says why. Observe it filtered on input.watch_id before calling ${prefix}::watch; read the thing with ${readWith}.`,
    id: `${prefix}::on-event`,
    input: Event,
    output: Event,
    private: true,
  });
  const watch = defineFunction({
    description: `Watches ${called} for this chat and answers its state now. Observe ${prefix}::on-event with your watch_id first. Ends by itself when it is ${doneWhen}, at expires_at, when nothing observes it for an hour, or when it cannot be read. Call it again with the same watch_id after a change of your own: the state it answers then counts as told. With the watch_id of a watch that has ended it starts again, and untold names what was never told; if the thing is ${doneWhen}, nothing starts and the answer is completed.`,
    error: Schema.Union([WatchRefused, WatchUnreadable, CallFailed]),
    guard: { facts: () => ({ effect: "write" as const }) },
    // Only the worker's own record of the watch: nothing at the service, and nobody is told.
    onBehalf: "nobody_else",
    id: `${prefix}::watch`,
    input: takesOnly(
      Schema.Struct({
        expires_at: Instant.annotate({
          description:
            "When the watch ends at the latest, with its offset (RFC 3339), at most 30 days ahead.",
        }),
        thing,
        watch_id: WatchId,
      })
    ),
    output: Answer,
  });
  const unwatch = defineFunction({
    description: `Stops a watch of ${called}. No event says so. Nothing is untold after it.`,
    error: Schema.Union([WatchUnknown, CallFailed]),
    guard: { facts: () => ({ effect: "write" as const }) },
    // Only the worker's own record of the watch: nothing at the service, and nobody is told.
    onBehalf: "nobody_else",
    id: `${prefix}::unwatch`,
    input: takesOnly(ById),
    output: Answer,
  });
  const watchStatus = defineFunction({
    description: `Says how a watch of ${called} stands, or why it ended, and what is untold, without asking the service. An ended one is known for a week.`,
    error: Schema.Union([WatchUnknown, CallFailed]),
    id: `${prefix}::watch-status`,
    input: ById,
    output: Answer,
    readOnly: true,
  });
  const watchLook = defineFunction({
    description: `Looks at what ${prefix}::watch follows and calls ${prefix}::on-event for what changed. Runs by itself while a watch is on; call it to look now.`,
    error: CallFailed,
    id: `${prefix}::watch-look`,
    input: takesOnly(Schema.Struct({})),
    internal: true,
    onBehalf: "nobody_else",
    output: LookReport,
  });
  return {
    onEvent,
    prefix,
    snapshot,
    thing,
    unwatch,
    watch,
    watchLook,
    watchStatus,
  };
};
