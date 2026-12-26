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
import { attempt } from "./outbox.ts";
import { dismiss, receiptKey } from "./receipts.ts";
import { replace, rows } from "./store.ts";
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

/** Asks the device once. The sender tries again, so the notice itself is not kept. */
const tell = (
  input: Input,
  prior: Row | undefined,
  now: number,
  send: typeof publish
) =>
  Effect.gen(function* askDevice() {
    let isAsked = false;
    const { id, revision } = input;
    const row = yield* attempt(
      {
        attempts: prior?.attempts ?? 0,
        chat: { id, revision },
        created: prior?.created ?? now,
        expires: Number.MAX_SAFE_INTEGER,
        key: receiptKey(HARNESS, deliveryId(input)),
        receipt: "",
        retry: -1,
        state: "pending",
      },
      payloadOf(input, yield* settingIsOn("NOTIFY_CHAT_LINKS")),
      now,
      prior,
      (path, payload) => {
        isAsked = true;
        return send(path, payload);
      }
    ).pipe(
      Effect.catchTag("DeliveryUnknown", () => Effect.succeed(undefined)),
      // Before the device was asked it is a clear refusal, after that nobody can say.
      Effect.catchTag("OutboxUnavailable", (failure) =>
        isAsked ? Effect.succeed(undefined) : Effect.fail(failure)
      )
    );
    if (row?.state === "accepted") {
      return "sent" as const;
    }
    return row?.state === "pending"
      ? ("refused" as const)
      : ("unknown" as const);
  });

export const ring = (
  input: Input,
  send = publish
): Effect.Effect<Result, never, IIIWorker> =>
  Effect.gen(function* tellOfChat() {
    const now = yield* Clock.currentTimeMillis;
    const all = yield* rows;
    const mine = all.filter(({ chat }) => chat?.id === input.id);
    const prior = mine.find(({ chat }) => chat?.revision === input.revision);
    const isPast = mine.some(
      ({ chat }) => chat !== undefined && chat.revision > input.revision
    );
    if (isPast || prior?.state === "withdrawn" || prior?.over !== undefined) {
      // Replaced or taken back meanwhile: it is not wanted any more.
      return "sent" as const;
    }
    if (prior?.state === "unknown") {
      return "unknown" as const;
    }
    const older = mine.filter((row) => row !== prior);
    if (prior?.state !== "accepted") {
      const stands = yield* behind(input, all, now);
      if (stands === "wait") {
        return "refused" as const;
      }
      if (stands === "told") {
        // What an older one told of is over, or it would be among the items.
        yield* Effect.ignore(takeOff(mine, send));
        return "sent" as const;
      }
      const result = yield* tell(input, prior, now, send);
      if (result !== "sent") {
        return result;
      }
    }
    yield* Effect.ignore(takeOff(older, send));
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
    const { id, revision } = input;
    const mine = (yield* rows).filter(({ chat }) => chat?.id === id);
    const past = mine.filter(
      ({ chat }) => chat !== undefined && chat.revision <= revision
    );
    if (
      mine.every(({ chat }) => chat === undefined || chat.revision < revision)
    ) {
      // So that a send which comes late does not ring for what is over.
      yield* replace({
        attempts: 0,
        chat: { id, revision },
        created: yield* Clock.currentTimeMillis,
        expires: Number.MAX_SAFE_INTEGER,
        key: receiptKey(HARNESS, deliveryId(input)),
        receipt: "",
        retry: 0,
        state: "withdrawn",
      });
    }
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
