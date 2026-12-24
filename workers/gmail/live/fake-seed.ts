// The mailboxes the Gmail fake (live/fake.ts) starts with: per account, two messages (one plain,
// one HTML with a CSV and a PDF attached), system labels and one of the person's own.
import { seedSettings } from "./fake-settings.ts";
import type { Settings } from "./fake-settings.ts";

export interface Header {
  name: string;
  value: string;
}
export interface Stored {
  id: string;
  threadId: string;
  labelIds: string[];
  internalDate: string;
  snippet: string;
  payload: Record<string, unknown> & { headers: Header[] };
}
type Ref = Pick<Stored, "id" | "labelIds" | "threadId">;
/** One record of the mailbox's history. */
export interface Happened {
  id: string;
  labelsAdded?: { labelIds: string[]; message: Ref }[];
  labelsRemoved?: { labelIds: string[]; message: Ref }[];
  messagesAdded?: { message: Ref }[];
}
export interface Mailbox {
  settings: Settings;
  messages: Map<string, Stored>;
  drafts: Map<string, Stored>;
  filters: Map<string, Record<string, unknown>>;
  labels: { id: string; name: string; type: "system" | "user" }[];
  next: number;
  /** What changed, oldest first, as history.list answers it; ids only grow. */
  history: Happened[];
}

export const b64 = (text: string) =>
  Buffer.from(text, "utf-8").toString("base64url");

export const seed = (account: string): Mailbox => {
  const me = `${account}@example.com`;
  const message = (
    id: string,
    thread: string,
    from: string,
    subject: string,
    text: string,
    minutesAgo: number,
    extra: Record<string, unknown> = {}
  ): Stored => ({
    id,
    internalDate: String(
      Date.parse("2026-12-08T09:00:00Z") - minutesAgo * 60_000
    ),
    labelIds: ["INBOX", "UNREAD"],
    payload: {
      body: { data: b64(text), size: text.length },
      headers: [
        { name: "From", value: from },
        { name: "To", value: me },
        { name: "Subject", value: subject },
        { name: "Date", value: "Tue, 8 Dec 2026 09:00:00 +0000" },
        { name: "Message-ID", value: `<${id}@example.com>` },
        // Every seeded sender is a list, so unsubscribing can be tried on any message.
        {
          name: "List-Unsubscribe",
          value: "<mailto:leave@example.com?subject=unsubscribe>",
        },
      ],
      mimeType: "text/plain",
      ...extra,
    },
    snippet: text.slice(0, 40),
    threadId: thread,
  });
  const csv = "item,cost\nsoil,12\n";
  const messages = [
    message(
      `${account}-m1`,
      `${account}-t1`,
      "Ada <ada@example.com>",
      "Plants",
      "Did you water the plants?",
      30
    ),
    message(
      `${account}-m2`,
      `${account}-t2`,
      "Billing <billing@example.com>",
      "Invoice",
      "",
      90,
      {
        body: { size: 0 },
        mimeType: "multipart/mixed",
        parts: [
          {
            mimeType: "multipart/alternative",
            parts: [
              {
                body: { data: b64("<p>Your <b>invoice</b> is attached.</p>") },
                mimeType: "text/html",
              },
            ],
          },
          {
            body: { attachmentId: "att-csv", size: csv.length },
            filename: "invoice.csv",
            mimeType: "text/csv",
            partId: "1",
          },
          {
            body: { attachmentId: "att-pdf", size: 52_000 },
            filename: "invoice.pdf",
            mimeType: "application/pdf",
            partId: "2",
          },
        ],
      }
    ),
  ];
  return {
    settings: seedSettings(account),
    drafts: new Map(),
    filters: new Map(),
    history: [],
    labels: [
      { id: "INBOX", name: "INBOX", type: "system" },
      { id: "UNREAD", name: "UNREAD", type: "system" },
      { id: "STARRED", name: "STARRED", type: "system" },
      { id: "SENT", name: "SENT", type: "system" },
      { id: "TRASH", name: "TRASH", type: "system" },
      { id: "Label_1", name: "Receipts", type: "user" },
    ],
    messages: new Map(messages.map((each) => [each.id, each])),
    next: 1,
  };
};
