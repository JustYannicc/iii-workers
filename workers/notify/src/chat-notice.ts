// notify::chat-notice: iii's harness says that a chat needs the person, is done, failed or stopped at a
// limit, and the device says so in fixed words. The harness decides whether and when, and tries again;
// this never does. Its answer tells three things apart: sent, surely not sent, nobody can say.
//
// Inbox tells of held calls itself, and of the rest until INBOX_CHAT_NOTICE leaves that to this. The
// receipts of its notices say whether it did, so the device does not ring twice for one thing. In doubt
// it rings: twice is better than a question nobody hears.
import { Clock, Config, Effect } from "effect";
import { implement, knownCaller } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { chatAddress, chatWords } from "./chat-words.ts";
import { chatNotice, NotForCaller } from "./contracts.ts";
import {
  heldCallDeliveryIds,
  inboxDeliveryIds,
  inboxNoticeKey,
} from "./inbox-ids.ts";
import { decisionOrigin, publish } from "./ntfy.ts";
import type { Outcome } from "./ntfy.ts";
import { attempt } from "./outbox.ts";
import { dismiss, receiptKey } from "./receipts.ts";
import { lookup, replace, rows } from "./store.ts";
import type { Payload, Row } from "./store.ts";

type Input = typeof chatNotice.input.Type;
type Item = NonNullable<Input["items"]>[number];
type Result = (typeof chatNotice.output.Type)["result"];

const HARNESS = "harness";
/** Inbox hears of an item at the same moment, and asks the gate about it before it tells. */
const INBOX_HAS_MS = 60_000;

const deliveryId = ({ id, revision }: Pick<Input, "id" | "revision">) =>
  JSON.stringify(["chat-notice", id, revision]);

const settingIsOn = (name: string) =>
  Config.Boolean(name).pipe(
    Config.withDefault(false),
    Effect.orElseSucceed(() => false)
  );

/** "told": Inbox has seen to it. "wait": it may be about to. "ring": nobody did. */
const standing = (
  item: Item,
  known: ReadonlyMap<string, Row>,
  now: number,
  isLeftToChats: boolean
): "ring" | "told" | "wait" => {
  if (item.kind === "action" && !isLeftToChats) {
    // Only the person can do it, and an agent words it anew at any time. Inbox tells of it once an hour at
    // most, also once it is back from being away, and its silence is meant.
    return "told";
  }
  const other = inboxDeliveryIds(
    inboxNoticeKey({ about: "other", askedAt: item.raised_at, id: item.id })
  );
  const isHeldCall = item.kind === "approval";
  const receipts = [
    ...(isHeldCall
      ? heldCallDeliveryIds({ askedAt: item.raised_at, id: item.id })
      : []),
    ...other,
  ].flatMap((id) => known.get(receiptKey("inbox", id)) ?? []);
  // Inbox goes on about a held call after a refusal and after an unclear answer. About the rest it does not.
  const isTold = isHeldCall
    ? receipts.length > 0
    : receipts.some(
        ({ state }) => state === "accepted" || state === "withdrawn"
      );
  if (isTold) {
    return "told";
  }
  const isInboxes = isHeldCall || !isLeftToChats;
  return isInboxes &&
    receipts.length === 0 &&
    now - item.raised_at < INBOX_HAS_MS
    ? "wait"
    : "ring";
};

const payloadOf = (input: Input, linksToChat: boolean): Payload => {
  const origin = decisionOrigin(process.env.NOTIFY_CONSOLE_URL ?? "");
  const isOne = (input.count ?? 1) === 1;
  return {
    ...chatWords(input.kind, input.count),
    ...(origin !== undefined && {
      click: chatAddress(
        origin,
        linksToChat && isOne ? input.session_id : undefined
      ),
    }),
  };
};

/** What Inbox did about what waits behind the notice. One thing nobody told of is enough to ring. */
const behind = (input: Input, all: readonly Row[], now: number) =>
  Effect.gen(function* compareWithInbox() {
    const items = input.items ?? [];
    if (input.kind !== "needs-you" || items.length === 0) {
      return "ring" as const;
    }
    const known = new Map(all.map((row) => [row.key, row]));
    const isLeftToChats = yield* settingIsOn("INBOX_CHAT_NOTICE");
    const stands = new Set(
      items.map((item) => standing(item, known, now, isLeftToChats))
    );
    if (stands.has("ring")) {
      return "ring" as const;
    }
    return stands.has("wait") ? ("wait" as const) : ("told" as const);
  });

/** Takes these off the device. One it did not confirm is asked for again every minute for an hour. */
const takeOff = (old: readonly Row[], send: typeof publish) =>
  Effect.gen(function* dismissAll() {
    let isGone = true;
    for (const { chat, state } of old) {
      if (chat !== undefined && state !== "withdrawn") {
        const { status } = yield* dismiss(HARNESS, deliveryId(chat), send);
        // Without a receipt there is nothing to take off by, now or later.
        isGone &&= status !== "unconfirmed" || state === "unknown";
      }
    }
    return isGone;
  });

/** Says that nothing older than this is wanted, so that a send which comes late does not ring. */
const mark = (input: Input, now: number) =>
  replace({
    attempts: 0,
    chat: { id: input.id, revision: input.revision },
    created: now,
    expires: Number.MAX_SAFE_INTEGER,
    key: receiptKey(HARNESS, deliveryId(input)),
    receipt: "",
    retry: 0,
    state: "withdrawn",
  });

const revisionsOf = (all: readonly Row[], id: string) =>
  all.filter(({ chat }) => chat?.id === id);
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
  input: Input,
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
      key: receiptKey(HARNESS, deliveryId(input)),
      receipt: "",
      retry: -1,
      state: "pending",
    };
    const askUnlessPast: typeof publish = (path, payload) =>
      Effect.gen(function* lookAgain() {
        asked.seen = revisionsOf(yield* rows, id);
        if (hasNewer(asked.seen, revision)) {
          return { kind: "refused" as const };
        }
        const answer = yield* send(path, payload);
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
      payloadOf(input, yield* settingIsOn("NOTIFY_CHAT_LINKS")),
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

export const ring = (
  input: Input,
  send = publish
): Effect.Effect<Result, never, IIIWorker> =>
  Effect.gen(function* tellOfChat() {
    const { id, revision } = input;
    const now = yield* Clock.currentTimeMillis;
    const all = yield* rows;
    let mine: readonly Row[] = revisionsOf(all, id);
    const prior = mine.find(({ chat }) => chat?.revision === revision);
    if (hasNewer(mine, revision)) {
      // Replaced or taken back meanwhile: it is not wanted any more.
      return "sent" as const;
    }
    if (prior?.state === "withdrawn" || prior?.over !== undefined) {
      // Over as well, and the last try may have ended before the older ones were off.
      yield* Effect.ignore(takeOff(mine, send));
      return "sent" as const;
    }
    if (prior?.state === "unknown") {
      return "unknown" as const;
    }
    if (prior?.state !== "accepted") {
      const stands = yield* behind(input, all, now);
      if (stands === "wait") {
        return "refused" as const;
      }
      if (stands === "told") {
        if (prior === undefined) {
          yield* mark(input, now);
        }
        // What an older one told of is over, or it would be among the items. Read after the mark, so that
        // one which came meanwhile is among them.
        yield* Effect.ignore(takeOff(revisionsOf(yield* rows, id), send));
        return "sent" as const;
      }
      const { result, seen } = yield* tell(input, prior, now, send);
      if (hasNewer(seen, revision)) {
        yield* Effect.ignore(
          takeOff(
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

export const takeBack = (
  input: Input,
  send = publish
): Effect.Effect<Result, never, IIIWorker> =>
  Effect.gen(function* endNotice() {
    // Before the look at what there is: a send that claims its place after it sees the mark.
    yield* mark(input, yield* Clock.currentTimeMillis);
    const past = revisionsOf(yield* rows, input.id).filter(
      ({ chat }) => chat !== undefined && chat.revision <= input.revision
    );
    return (yield* takeOff(past, send))
      ? ("sent" as const)
      : ("refused" as const);
  }).pipe(
    Effect.catchTag("OutboxUnavailable", () =>
      Effect.succeed("refused" as const)
    )
  );

export const chatNoticeLive = implement(chatNotice, (input) =>
  Effect.gen(function* answerHarness() {
    if (process.env.NOTIFY_BACKEND !== "ntfy") {
      return { result: "refused" as const };
    }
    const { name, recognition } = yield* knownCaller;
    if (recognition === "unanswered") {
      return { result: "refused" as const };
    }
    if (recognition !== "recognised" || name !== HARNESS) {
      return yield* new NotForCaller({});
    }
    return {
      result: yield* input.op === "send" ? ring(input) : takeBack(input),
    };
  })
);
