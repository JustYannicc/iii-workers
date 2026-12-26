// Held calls that no chat of iii's own agent asked for: another program's, or a person's own click on a
// page of iii. The harness's list need not have them, so the gate is asked for them once a minute.
import { Clock, Effect, Option, Schema, Semaphore } from "effect";
import type { Duration } from "effect";
import { callerIs, EvlogLogger, implement, sayingChanges } from "iii-effect";

import { decideLink, InboxError } from "./contracts.ts";
import type { Item } from "./contracts.ts";
import { isOutside, pendingRows } from "./decide/gate.ts";
import { remember } from "./decide/links.ts";
import { heldId, linkTo, OpenPage } from "./decide/place.ts";
import { deliver, noticeKey } from "./delivery.ts";
import { settings } from "./settings.ts";
import { pendingRecord } from "./stock-contracts.ts";
import { approvalItem, CLICKS } from "./stock-items.ts";
import { holdOf } from "./stock-lookup.ts";
import { receipts } from "./store.ts";
import type { Receipt } from "./store.ts";

/** The little a message needs. A row the decision page can't read is still told of. */
const RowSchema = Schema.Struct({
  approved: Schema.optionalKey(Schema.Boolean),
  function_call_id: Schema.String,
  held_by: Schema.optionalKey(Schema.String),
  outside_chat: Schema.optionalKey(Schema.Boolean),
  pending_at: Schema.Int,
  session_id: Schema.String,
});
type Row = typeof RowSchema.Type;
const readRow = Schema.decodeUnknownOption(RowSchema);

/** What a call goes by when the harness has no id for it. */
const ownId = (sessionId: string, functionCallId: string) =>
  `outside/${sessionId}/${functionCallId}`;

const itemOf = (row: Row): Item => ({
  asker: "Another program",
  body: "",
  functionCallId: row.function_call_id,
  id: ownId(row.session_id, row.function_call_id),
  kind: "approval",
  outsideChat: true,
  prompts: [],
  raisedAt: row.pending_at,
  sessionId: row.session_id,
  status: "open",
  title: "",
});

/** Whether an item is a call from outside that can be told of by its ids. */
export const isFromOutside = ({
  functionCallId,
  outsideChat,
  sessionId,
}: Item) =>
  outsideChat === true &&
  functionCallId !== undefined &&
  sessionId !== undefined;

const isSameCall = (
  one: Pick<Item, "functionCallId" | "sessionId">,
  other: Pick<Item, "functionCallId" | "sessionId">
) =>
  one.functionCallId === other.functionCallId &&
  one.sessionId === other.sessionId;

/** The whole of the gate's list, or a failure when it takes this long. */
const listedWithin = (limit: Duration.Input) =>
  pendingRows.pipe(Effect.timeout(limit));

/**
 * The calls from outside a message is due for now. Whoever clicked on a page has it open and is led to
 * the decision there, so their phone rings only when the call still waits a while later.
 */
const dueNow = (native: readonly Item[]) =>
  Effect.gen(function* listOutside() {
    const answered = yield* listedWithin("20 seconds");
    const rows = answered.flatMap((each) => Option.toArray(readRow(each)));
    const { ownClickMinutes } = yield* settings.get;
    const now = yield* Clock.currentTimeMillis;
    const due = rows.filter(
      (row) =>
        isOutside(row) &&
        row.approved !== true &&
        (row.held_by !== CLICKS ||
          now - row.pending_at >= ownClickMinutes * 60_000)
    );
    const unreadable = answered.length - rows.length;
    if (unreadable === 0) {
      return due.map(itemOf);
    }
    (yield* EvlogLogger).set({ outside: { unreadable } });
    // One of those rows may be a call the harness knows, and it must not go untold.
    const known = rows.map(itemOf);
    return [
      ...due.map(itemOf),
      ...native.filter((item) => !known.some((each) => isSameCall(each, item))),
    ];
  }).pipe(
    sayingChanges("inbox asking the gate for calls from outside chats", {
      say: "kind",
    }),
    // While it can't be asked, those the harness knows.
    Effect.orElseSucceed(() => native)
  );

/**
 * What the call was told of under, or was to be: its receipt names it, whichever list it came from then.
 * One that went out counts before one that was refused. A message that could not carry the link, since
 * the gate could not be read about the call, does not count once it can: the one with the link follows.
 * Nor does a refused one with the link while it can't.
 */
const keptKey = (item: Item, seen: ReadonlyMap<string, Receipt>) => {
  const isReadable = item.kind === "approval";
  const unread = noticeKey({ ...item, kind: "external" });
  const about = [...seen.values()].filter(
    ({ held, key, status }) =>
      held !== undefined &&
      key.startsWith("notify/") &&
      (isReadable ? key !== unread : status !== "waiting" || key === unread) &&
      held.raisedAt === item.raisedAt &&
      isSameCall(held, item)
  );
  return (about.find(({ status }) => status !== "waiting") ?? about.at(0))?.key;
};

/** One round at a time, so that the harness's event and the minute's look can't both tell of a call. */
const rounds = Semaphore.makeUnsafe(1);

/** Tells of the calls from outside. One the harness lists goes by its id there, which others look up. */
export const deliverOutside = (items: readonly Item[]) =>
  Effect.gen(function* tellOutside() {
    const native = items.filter(isFromOutside);
    const due = yield* dueNow(native);
    if (due.length === 0) {
      return;
    }
    const seen = yield* receipts;
    for (const item of due) {
      const { id } = native.find((each) => isSameCall(each, item)) ?? item;
      const named = { ...item, id };
      yield* deliver(named, seen, keptKey(named, seen));
    }
  }).pipe(rounds.withPermits(1));

const readRecord = Schema.decodeUnknownOption(pendingRecord);

const readIds = Schema.decodeUnknownOption(
  Schema.Struct({
    outside_chat: Schema.optionalKey(Schema.Unknown),
    session_id: Schema.String,
  })
);
/**
 * The calls from outside that only the gate lists, for the console's list, and whether these are all.
 * The person looks at that list and may answer something else on it, so a slow gate gets little time. A
 * gate without such a list, or none at all, has no such calls.
 */
export const onlyAtGate = (items: readonly Item[]) =>
  listedWithin("3 seconds").pipe(
    Effect.map((rows) => ({ isWhole: true, rows })),
    Effect.catchTag("CallFailed", (failure) =>
      failure.code === "function_not_found"
        ? Effect.succeed({ isWhole: true, rows: [] })
        : Effect.fail(failure)
    ),
    sayingChanges("inbox listing calls from outside chats", { say: "kind" }),
    Effect.orElseSucceed(() => ({ isWhole: false, rows: [] })),
    Effect.map(({ isWhole, rows }) => ({
      // A row that can't be read may be one of them, but for one that names a chat: the harness lists that.
      isWhole:
        isWhole &&
        rows.every(
          (each) =>
            Option.isSome(readRecord(each)) ||
            Option.match(readIds(each), {
              onNone: () => false,
              onSome: ({ outside_chat: outside, session_id }) =>
                !isOutside({ outside_chat: outside === true, session_id }),
            })
        ),
      items: rows
        .flatMap((each) => Option.toArray(readRecord(each)))
        .filter((record) => isOutside(record) && record.approved !== true)
        .map((record) => {
          const { function_call_id, pending_at, session_id } = record;
          return approvalItem(
            {
              harness: "iii",
              id: ownId(session_id, function_call_id),
              kind: "approval",
              ref: { function_call_id },
              root_session_id: session_id,
              session_id,
              since_ms: pending_at,
              summary: "",
            },
            record
          );
        })
        .filter((item) => !items.some((each) => isSameCall(each, item))),
    }))
  );

/** The address of the decision page for one call that a click of the person's is waiting on. */
export const decideLinkLive = implement(
  decideLink,
  ({ function_call_id, session_id }) =>
    Effect.gen(function* linkToDecide() {
      if (!(yield* callerIs((worker) => worker === CLICKS))) {
        return yield* new InboxError({ reason: "forbidden" });
      }
      const open = yield* OpenPage;
      if (Option.isNone(open)) {
        return yield* new InboxError({ reason: "closed" });
      }
      const held = yield* holdOf({
        functionCallId: function_call_id,
        sessionId: session_id,
      });
      if (
        held === null ||
        held.pending.approved === true ||
        held.pending.held_by !== CLICKS
      ) {
        (yield* EvlogLogger).set({ link: "not_waiting" });
        return yield* new InboxError({ reason: "missing" });
      }
      const { folder, origin } = open.value;
      yield* remember(folder, [{ function_call_id, session_id }]);
      return { url: linkTo(origin, heldId(session_id, function_call_id)) };
    })
);
