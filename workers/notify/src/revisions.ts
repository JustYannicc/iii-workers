// The sender owns retries. Keep only its receipt and revision, never the words it asked us to send.
import { Clock, Effect } from "effect";
import { knownCaller } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { NotForCaller } from "./contracts.ts";
import type { Outcome, publish } from "./ntfy.ts";
import { attempt } from "./outbox.ts";
import { dismiss, receiptKey } from "./receipts.ts";
import { lookup, replace, rows } from "./store.ts";
import type { Payload, Row } from "./store.ts";

type Sender = "harness" | "notifications";
type Revision = NonNullable<Row["chat"]>;
type Result = "sent" | "refused" | "unknown";

/** False means nothing was sent and the sender can try again. */
export const deviceFor = (sender: Sender) =>
  Effect.gen(function* checkCaller() {
    if (process.env.NOTIFY_BACKEND !== "ntfy") {
      return false;
    }
    const { name, recognition } = yield* knownCaller;
    if (recognition === "unanswered") {
      return false;
    }
    if (recognition !== "recognised" || name !== sender) {
      return yield* new NotForCaller({});
    }
    return true;
  });

const deliveryId = ({ id, revision }: Revision) =>
  JSON.stringify(["chat-notice", id, revision]);

/** Takes these off the device. One it did not confirm is asked for again every minute for an hour. */
const takeOff = (sender: Sender, old: readonly Row[], send: typeof publish) =>
  Effect.gen(function* dismissAll() {
    let isGone = true;
    for (const { chat, state } of old) {
      if (chat !== undefined && state !== "withdrawn") {
        const { status } = yield* dismiss(sender, deliveryId(chat), send);
        // Without a receipt there is nothing to take off by, now or later.
        isGone &&= status !== "unconfirmed" || state === "unknown";
      }
    }
    return isGone;
  });

/** Says that nothing older than this is wanted, so that a send which comes late does not ring. */
const mark = (sender: Sender, input: Revision, now: number) =>
  replace({
    attempts: 0,
    chat: { id: input.id, revision: input.revision },
    created: now,
    expires: Number.MAX_SAFE_INTEGER,
    key: receiptKey(sender, deliveryId(input)),
    receipt: "",
    retry: 0,
    state: "withdrawn",
  });

// Older receipts have no sender field. The key already names the sender, even for those.
const revisionsOf = (sender: Sender, all: readonly Row[], id: string) =>
  all.filter(
    ({ chat, key }) =>
      chat?.id === id && key === receiptKey(sender, deliveryId(chat))
  );
const hasNewer = (mine: readonly Row[], revision: number) =>
  mine.some(({ chat }) => chat !== undefined && chat.revision > revision);

/**
 * The claim of an attempt that surely rang nothing goes back to pending. Storage may have kept it although
 * it could not say so, and the next try would take it for one that may have rung.
 */
const reopen = (claimed: Pick<Row, "attempts" | "created" | "key">) =>
  Effect.gen(function* freeForNextTry() {
    const row = yield* lookup(claimed.key);
    if (
      row?.state === "unknown" &&
      row.over === undefined &&
      row.created === claimed.created &&
      row.attempts === claimed.attempts + 1
    ) {
      yield* replace({ ...row, state: "pending" }, row);
    }
  }).pipe(Effect.ignore);

/** What came of asking the device: a refusal as long as it was not asked. */
interface Asked {
  outcome: Outcome["kind"];
  seen: readonly Row[];
}

/**
 * Asks the device once. The sender tries again, so the notice itself is not kept. `seen` is what was stored
 * right after the claim: of two calls at the same time at least one sees the other there.
 */
const tell = (
  sender: Sender,
  input: Revision,
  payload: Payload,
  prior: Row | undefined,
  now: number,
  send: typeof publish
) =>
  Effect.gen(function* askDevice() {
    const { id, revision } = input;
    const engine = yield* Effect.context<IIIWorker>();
    const asked: Asked = { outcome: "refused", seen: [] };
    const row: Row = {
      attempts: prior?.attempts ?? 0,
      chat: { id, revision },
      created: prior?.created ?? now,
      expires: Number.MAX_SAFE_INTEGER,
      key: receiptKey(sender, deliveryId(input)),
      receipt: "",
      retry: -1,
      state: "pending",
    };
    const askUnlessPast: typeof publish = (path, notice) =>
      Effect.gen(function* lookAgain() {
        asked.seen = revisionsOf(sender, yield* rows, id);
        if (hasNewer(asked.seen, revision)) {
          return { kind: "refused" as const };
        }
        const answer = yield* send(path, notice);
        asked.outcome = answer.kind;
        return answer;
      }).pipe(
        Effect.catchTag("OutboxUnavailable", () =>
          Effect.succeed({ kind: "refused" as const })
        ),
        Effect.provide(engine)
      );
    const settled = yield* attempt(
      row,
      payload,
      now,
      prior,
      askUnlessPast
    ).pipe(
      Effect.catchTags({
        // Another call holds the claim or has moved it: the row says to the next try what came of that.
        DeliveryUnknown: () => Effect.succeed(undefined),
        OutboxUnavailable: () =>
          asked.outcome === "refused"
            ? reopen(row).pipe(Effect.as(undefined))
            : Effect.succeed(undefined),
      })
    );
    const { outcome, seen } = asked;
    if (settled?.state === "accepted") {
      return { result: "sent" as const, seen };
    }
    return {
      result:
        outcome === "refused" ? ("refused" as const) : ("unknown" as const),
      seen,
    };
  });

export const ringRevision = (
  sender: Sender,
  input: Revision,
  send: typeof publish,
  prepare: (
    all: readonly Row[],
    now: number
  ) => Effect.Effect<Payload | "told" | "wait">
): Effect.Effect<Result, never, IIIWorker> =>
  Effect.gen(function* sendNotice() {
    const { id, revision } = input;
    const now = yield* Clock.currentTimeMillis;
    const all = yield* rows;
    let mine: readonly Row[] = revisionsOf(sender, all, id);
    const prior = mine.find(({ chat }) => chat?.revision === revision);
    if (hasNewer(mine, revision)) {
      // Replaced or taken back meanwhile: it is not wanted any more.
      return "sent" as const;
    }
    if (prior?.state === "withdrawn" || prior?.over !== undefined) {
      // Over as well, and the last try may have ended before the older ones were off.
      yield* Effect.ignore(takeOff(sender, mine, send));
      return "sent" as const;
    }
    if (prior?.state === "unknown") {
      return "unknown" as const;
    }
    if (prior?.state !== "accepted") {
      const next = yield* prepare(all, now);
      if (next === "wait") {
        return "refused" as const;
      }
      if (next === "told") {
        if (prior === undefined) {
          yield* mark(sender, input, now);
        }
        // What an older one told of is over, or it would be among the items. Read after the mark, so that
        // one which came meanwhile is among them.
        yield* Effect.ignore(
          takeOff(sender, revisionsOf(sender, yield* rows, id), send)
        );
        return "sent" as const;
      }
      const { result, seen } = yield* tell(
        sender,
        input,
        next,
        prior,
        now,
        send
      );
      if (hasNewer(seen, revision)) {
        yield* Effect.ignore(
          takeOff(
            sender,
            seen.filter(({ chat }) => chat?.revision === revision),
            send
          )
        );
        return "sent" as const;
      }
      if (result !== "sent") {
        return result;
      }
      mine = seen;
    }
    yield* Effect.ignore(
      takeOff(
        sender,
        mine.filter(({ chat }) => chat?.revision !== revision),
        send
      )
    );
    return "sent" as const;
  }).pipe(
    Effect.catchTag("OutboxUnavailable", () =>
      Effect.succeed("refused" as const)
    )
  );

export const withdrawRevision = (
  sender: Sender,
  input: Revision,
  send: typeof publish
): Effect.Effect<Result, never, IIIWorker> =>
  Effect.gen(function* endNotice() {
    // Before the look at what there is: a send that claims its place after it sees the mark.
    yield* mark(sender, input, yield* Clock.currentTimeMillis);
    const past = revisionsOf(sender, yield* rows, input.id).filter(
      ({ chat }) => chat !== undefined && chat.revision <= input.revision
    );
    return (yield* takeOff(sender, past, send))
      ? ("sent" as const)
      : ("refused" as const);
  }).pipe(
    Effect.catchTag("OutboxUnavailable", () =>
      Effect.succeed("refused" as const)
    )
  );
