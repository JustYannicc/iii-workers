// The ids Inbox's notices go out under. Inbox sends with them, and notify can look up by them whether
// Inbox told of a held call. One place, since a second copy that drifted would ring twice, or not at
// all. Receipts are kept under them: a changed formula is a new id for everything that waits.
import { createHash } from "node:crypto";

const digest = (parts: readonly string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export interface InboxNotice {
  /**
   * "call": a held call the gate could be read about. "unread-call": one it could not. "other": a
   * question, or any other card.
   */
  readonly about: "call" | "other" | "unread-call";
  /** When it was asked, in Unix milliseconds: the harness's `since_ms`, the gate's `pending_at`. */
  readonly askedAt: number;
  /** The item's id, as the harness or Inbox gives it. */
  readonly id: string;
}

/**
 * What one notice is kept under. A held call's id names the call, and a call that was allowed can come
 * back under it with another request, such as a folder: when it was asked tells them apart.
 */
export const inboxNoticeKey = ({ about, askedAt, id }: InboxNotice) => {
  const asked = String(askedAt);
  if (about === "call") {
    return `notify/${digest([id, asked])}`;
  }
  return about === "unread-call"
    ? `notify/${digest([id, asked, "unread"])}`
    : `notify/${digest([id])}`;
};

/** What the one reminder about a held call is kept under, given the key of its first notice. */
export const inboxReminderKey = (firstKey: string) => `remind/${firstKey}`;

/** The delivery ids a notice may have gone out under: with its link, or without the one refused. */
export const inboxDeliveryIds = (key: string) =>
  [digest([key]), digest([key, "without link"])] as const;

/**
 * Every id Inbox may have told of this held call under, its reminder's among them: it did if notify
 * accepted any of them. Only for a call the harness gives a call id. Without one Inbox can't tell one
 * request from the next, and tells of it as of any other card.
 */
export const heldCallDeliveryIds = (
  call: Pick<InboxNotice, "askedAt" | "id">
) => {
  const first = inboxNoticeKey({ ...call, about: "call" });
  return [
    first,
    inboxNoticeKey({ ...call, about: "unread-call" }),
    inboxReminderKey(first),
  ].flatMap(inboxDeliveryIds);
};
