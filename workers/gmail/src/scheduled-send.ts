/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Sending a scheduled mail at its time, once. A send whose end nobody knows (Gmail had an error of
// its own, its answer was lost, the worker died meanwhile) is never sent again: the draft is looked
// at instead, since sending uses it up. Gone means that the mail went out; still there after a
// while means that nobody can say, and the person is told so.
import { wasNotAsked, wasNotSent } from "connect/service";
import { RefusedBy } from "connect/tool-contract";
import { asRun, onItsWay, Route } from "connect/tools";
import { Context, Duration, Effect, Option, Schema } from "effect";
import { asUnit } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { DraftNotFound } from "./compose-contracts.ts";
import { Draft, ME } from "./google.ts";
import type { ScheduleJournal } from "./rows.ts";
import { passing, rowsIn } from "./rows.ts";
import { Scheduled } from "./scheduled-contracts.ts";
import { gone, sendApproved } from "./send-approved.ts";
import { onRoute, stillThere } from "./send-by-tools.ts";
import { service } from "./service.ts";
import { onceKnown, stillOwned } from "./whose.ts";

/** The scheduled sends' rows. */
export const rows = rowsIn("gmail.scheduled", Scheduled);

/** In minutes. */
const DAY = 24 * 60;

/** Before each notice after the first: from a minute up to a day, and then each day for a month. */
const NOTICES = [
  1,
  5,
  30,
  120,
  480,
  ...Array.from({ length: 30 }, () => DAY),
].map((each) => Duration.minutes(each));

/** Every step a run may have taken, by which its history is deleted (forgetting.ts). */
export const STEPS = {
  activities: [
    "claim",
    "send",
    "record",
    "raise",
    ...NOTICES.map((_, round) => `tell-${round}`),
  ],
  clocks: ["send-at", ...NOTICES.map((_, round) => `tell-again-${round}`)],
};

/** How long the runs wait: shorter in tests. */
export const Waits = Context.Reference<{
  /** Before the person is told again, after the first, second, … notice that did not arrive. */
  readonly notices: readonly Duration.Duration[];
  /** Between the questions to iii's state while it is away. */
  readonly state: Duration.Duration;
  /** Between the tries of one send, and between the looks at a draft that may have gone out. */
  readonly tries: readonly Duration.Duration[];
}>("gmail/ScheduledWaits", {
  defaultValue: () => ({
    notices: NOTICES,
    state: Duration.seconds(5),
    tries: [2, 4, 8, 16].map((each) => Duration.seconds(each)),
  }),
});

export const Outcome = Schema.Struct({
  failure: Schema.optionalKey(Schema.String),
  gmail_status: Schema.optionalKey(Schema.Int),
  may_have_gone_out: Schema.optionalKey(Schema.Boolean),
  by_tools: Schema.optionalKey(Schema.Boolean),
  draft_unseen: Schema.optionalKey(Schema.Boolean),
  message_id: Schema.optionalKey(Schema.String),
  refused_by: Schema.optionalKey(RefusedBy),
  status: Schema.Literals(["sent", "gone", "changed", "failed"]),
});
export type Outcome = typeof Outcome.Type;

interface Payload {
  readonly account: string;
  readonly draft_id: string;
  readonly id: string;
}

const draftNow = ({ account, draft_id: id }: Payload) =>
  service
    .send({
      account,
      method: "GET",
      params: { id },
      path: `${ME}/drafts/{id}`,
      query: { format: "minimal" },
    })
    .pipe(service.as(Draft));

/** The row was dismissed while it was being sent. */
class Dismissed extends Schema.TaggedError<Dismissed>()("Dismissed", {}) {}
const DISMISSED: Outcome = { failure: "Dismissed", status: "failed" };

type Why = Pick<Outcome, "failure" | "gmail_status" | "refused_by">;

const failedBy = (failure: {
  readonly _tag: string;
  readonly by?: RefusedBy;
  readonly status?: number;
}): Why => ({
  failure: failure._tag,
  ...(failure.status !== undefined && { gmail_status: failure.status }),
  ...(failure.by !== undefined && { refused_by: failure.by }),
});

/** What became of a mail Gmail was asked to send without a clear answer, by looking at its draft. */
const whatBecameOf = Effect.fnUntraced(function* whatBecameOf(
  payload: Payload,
  why: Why
) {
  const { tries } = yield* Waits;
  const owner = yield* rows.ownerOf(payload.id);
  for (const wait of tries) {
    yield* Effect.sleep(wait);
    const look = yield* Effect.result(
      stillOwned(owner, payload.account).pipe(
        Effect.andThen(
          stillThere({ account: payload.account, id: payload.draft_id }, () =>
            draftNow(payload).pipe(Effect.mapError(gone(payload.draft_id)))
          ).pipe(onItsWay(service, payload.account))
        ),
        onceKnown,
        asRun,
        asUnit("gmail.scheduled.look", { scheduled_id: payload.id })
      )
    );
    if (look._tag === "Failure" && look.failure._tag === "DraftNotFound") {
      // The name may have changed hands while Gmail was asked: only this account's no draft counts.
      const whose = yield* Effect.result(stillOwned(owner, payload.account));
      if (whose._tag === "Success") {
        return { may_have_gone_out: false, status: "sent" } satisfies Outcome;
      }
    }
  }
  return {
    ...why,
    may_have_gone_out: true,
    status: "failed",
  } satisfies Outcome;
});

/** Whether a send that failed says that there is no such draft. */
const isNoDraft = (
  failure: { readonly _tag: string } & { readonly status?: number }
) => failure._tag === "DraftNotFound" || failure.status === 404;

/**
 * Whether a send that failed so is left at that, though it certainly did not go out: only one connect
 * never took is made again by itself. The person is told, and the draft is still there.
 */
const isLeftAt = (failure: { readonly _tag: string }) =>
  wasNotSent(failure) && !wasNotAsked(failure);

/** Whether an earlier try may have sent it: this run's before a crash, or an earlier version's. */
export const mayBeOut = ({ may_have_gone_out, send_attempts = 0 }: Scheduled) =>
  may_have_gone_out ?? send_attempts > 0;

/** The way a try went. */
interface Went {
  by: "api" | "tools";
}

/**
 * Sends the draft. Just before Gmail is asked, the row says that the mail may have gone out, and
 * after a plain refusal that it has not: so a run replayed after a crash knows.
 */
export const sendNow = (
  payload: Payload
): Effect.Effect<Outcome, CallFailed, IIIWorker | ScheduleJournal> =>
  Effect.gen(function* send() {
    const { tries } = yield* Waits;
    // The way of the last try: chosen anew for each, since the account's may have changed since.
    const went: Went = { by: "api" };
    /** Says which way it failed: what the person can do about it is not the same. */
    const failed = (outcome: Outcome): Outcome =>
      went.by === "tools" && outcome.status === "failed"
        ? { ...outcome, by_tools: true }
        : outcome;
    const isTheirs = stillOwned(
      yield* rows.ownerOf(payload.id),
      payload.account
    );
    for (let attempt = 0; ; attempt += 1) {
      const row = Option.getOrUndefined(yield* rows.get(payload.id));
      // Only a row still being sent is sent: one dismissed meanwhile is left as the person left it.
      if (row?.status !== "sending") {
        return DISMISSED;
      }
      if (mayBeOut(row)) {
        went.by = yield* Route.pipe(
          onItsWay(service, payload.account),
          // Swallowed on purpose: each look finds its own way, and this only words what is told.
          Effect.orElseSucceed(() => "api" as const)
        );
        return failed(
          yield* whatBecameOf(payload, { failure: "ServiceUnavailable" })
        );
      }
      const justBefore = rows
        .move(payload.id, (each) =>
          each.status === "sending"
            ? {
                ...each,
                may_have_gone_out: true,
                send_attempts: (each.send_attempts ?? 0) + 1,
              }
            : undefined
        )
        .pipe(
          Effect.flatMap(({ moved }) =>
            moved ? Effect.void : Effect.fail(new Dismissed())
          )
        );
      const result = yield* Effect.result(
        // Whose the name is, before its mailbox is looked at and once more right before the send.
        isTheirs.pipe(
          Effect.andThen(
            Effect.gen(function* onOneWay() {
              went.by = yield* Route;
              return yield* sendApproved({
                account: payload.account,
                approved: { message_id: row.draft_message_id },
                id: payload.draft_id,
                justBefore: isTheirs.pipe(Effect.andThen(justBefore)),
                ...(yield* onRoute),
              });
            }).pipe(onItsWay(service, payload.account))
          ),
          asRun,
          asUnit("gmail.scheduled.send", { scheduled_id: payload.id })
        )
      );
      let failure;
      // A look that failed did not see the draft, and a 404 at the send says that there is none, whatever
      // becomes the failure further down.
      let isUnseen = result._tag === "Failure";
      let isOver = false;
      if (result._tag === "Failure") {
        ({ failure } = result);
      } else {
        const answer = result.success;
        if (answer.result === "sent") {
          return {
            may_have_gone_out: false,
            message_id: answer.message.id,
            status: "sent",
          };
        }
        if (answer.result === "may_have_gone_out") {
          return failed(yield* whatBecameOf(payload, failedBy(answer.why)));
        }
        failure =
          answer.result === "draft_gone"
            ? new DraftNotFound({ id: payload.draft_id })
            : answer.why;
        isUnseen = isNoDraft(failure);
        isOver = isLeftAt(failure);
      }
      if (failure._tag === "CallFailed") {
        // The state worker is away: nothing was sent, and the whole of this is tried again.
        return yield* failure;
      }
      if (failure._tag === "Dismissed") {
        return DISMISSED;
      }
      if (!passing(failure)) {
        // A refusal is about this draft only while the name is still this account's: in another
        // mailbox there never was one.
        const whose = yield* Effect.result(isTheirs);
        if (whose._tag === "Failure") {
          ({ failure } = whose);
        }
      }
      if (failure._tag === "DraftNotFound") {
        return { may_have_gone_out: false, status: "gone" };
      }
      if (failure._tag === "NotWhatWasApproved") {
        return { status: "changed" };
      }
      const wait = tries[attempt];
      if (isOver || !passing(failure) || wait === undefined) {
        return failed({
          ...failedBy(failure),
          ...(isUnseen && went.by === "tools" && { draft_unseen: true }),
          may_have_gone_out: false,
          status: "failed",
        });
      }
      yield* rows.move(payload.id, (each) =>
        each.status === "sending"
          ? { ...each, may_have_gone_out: false }
          : undefined
      );
      yield* Effect.sleep(wait);
    }
  });
