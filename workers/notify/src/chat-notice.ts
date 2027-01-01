// notify::chat-notice: iii's harness says that a chat needs the person, is done, failed or stopped at a
// limit, and the device says so in fixed words. The harness decides whether and when, and tries again;
// this never does. Its answer tells three things apart: sent, surely not sent, nobody can say.
//
// Inbox tells of held calls itself, and of the rest until INBOX_CHAT_NOTICE leaves that to this. The
// receipts of its notices say whether it did, so the device does not ring twice for one thing. In doubt
// it rings: twice is better than a question nobody hears.
import { Config, Effect } from "effect";
import { implement } from "iii-effect";

import { chatAddress, chatWords } from "./chat-words.ts";
import { chatNotice } from "./contracts.ts";
import {
  heldCallDeliveryIds,
  inboxDeliveryIds,
  inboxNoticeKey,
} from "./inbox-ids.ts";
import { decisionOrigin, publish } from "./ntfy.ts";
import { receiptKey } from "./receipts.ts";
import { deviceFor, ringRevision, withdrawRevision } from "./revisions.ts";
import type { Payload, Row } from "./store.ts";

type Input = typeof chatNotice.input.Type;
type Item = NonNullable<Input["items"]>[number];

const HARNESS = "harness";
/** Inbox hears of an item at the same moment, and asks the gate about it before it tells. */
const INBOX_HAS_MS = 60_000;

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

export const ring = (input: Input, send = publish) =>
  ringRevision(HARNESS, input, send, (all, now) =>
    Effect.gen(function* prepareChat() {
      const stands = yield* behind(input, all, now);
      return stands === "ring"
        ? payloadOf(input, yield* settingIsOn("NOTIFY_CHAT_LINKS"))
        : stands;
    })
  );

export const takeBack = (input: Input, send = publish) =>
  withdrawRevision(HARNESS, input, send);

export const chatNoticeLive = implement(chatNotice, (input) =>
  Effect.gen(function* answerHarness() {
    if (!(yield* deviceFor(HARNESS))) {
      return { result: "refused" as const };
    }
    return {
      result: yield* input.op === "send" ? ring(input) : takeBack(input),
    };
  })
);
