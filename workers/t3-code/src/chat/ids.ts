// Which chat in iii is which thread in T3, and what each message is called on the other side. All
// of it is worked out from the ids themselves, so nothing is lost with a restart, and a message
// that comes back from the other side is known by its name.
import { createHash } from "node:crypto";

/** The agent's id in iii's console; sessions carry it as their harness. */
export const AGENT = "t3-code";

const FROM_CHAT = "iii:chat:";
const SHOWN = "t3-";
const HASHED = 24;

const hash = (...parts: readonly string[]) =>
  createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("hex")
    .slice(0, HASHED);

/** The chat that shows this thread: its own for one that began in iii, else one made for it. */
export const sessionOf = (threadId: string) =>
  threadId.startsWith(FROM_CHAT)
    ? threadId.slice(FROM_CHAT.length)
    : `${SHOWN}${Buffer.from(threadId).toString("base64url")}`;

/** Whether this chat is only a copy of a thread that began in T3. */
export const isCopy = (sessionId: string) => sessionId.startsWith(SHOWN);

/** The thread behind this chat. */
export const threadOf = (sessionId: string) =>
  isCopy(sessionId)
    ? Buffer.from(sessionId.slice(SHOWN.length), "base64url").toString()
    : `${FROM_CHAT}${sessionId}`;

/** What T3 calls a message written in iii, whose entry there is `entryId`. */
export const messageFromChat = (entryId: string) => `${FROM_CHAT}${entryId}`;

/** The entry in iii of a message T3 names, when iii wrote it. */
export const entryFromChat = (messageId: string) =>
  messageId.startsWith(FROM_CHAT)
    ? messageId.slice(FROM_CHAT.length)
    : undefined;

/** The key a message of T3's is sent to iii with; the harness makes the entry's id from it. */
export const messageKey = (messageId: string) => `${SHOWN}${hash(messageId)}`;
export const entryOfKey = (key: string) => `e_idem_${key}`;

/** The key of a turn that goes on with a run whose message iii has: one per turn that ended. */
export const goingOnKey = (runId: string, lastTurn: string) =>
  `${SHOWN}on-${hash(runId, lastTurn)}`;

/** Whether the harness hands this worker a turn it asked for itself. */
export const isOwnEntry = (entryId: string) =>
  entryId.startsWith(entryOfKey(SHOWN));

/** The entry of anything else T3 shows, such as an answer or a tool call. */
export const entryOf = (itemId: string, part = "") =>
  `t3_${hash(itemId, part)}`;

/**
 * Whether this worker made the entry: an answer, a note, a card or a message of T3's. T3 can work
 * out what those are called.
 */
export const isMadeHere = (entryId: string) =>
  entryId.startsWith("t3_") || entryId.includes("_t3_") || isOwnEntry(entryId);

/** The question card of a request of T3's in this turn: a turn that ended took its cards along. */
export const cardOf = (turnId: string, requestId: string) =>
  `t3_${hash(`${turnId}:${requestId}`)}`;

/** The entry in which the console looks for a card's state. */
export const entryOfCard = (turnId: string, card: string) =>
  `e_${turnId}_${card}`;
