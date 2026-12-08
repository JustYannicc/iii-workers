// Gmail in memory, per account, answering in the shapes Google documents, for a proof on a local
// engine with packages/google-suite/live/stand-in.ts. Enough of each route to exercise every
// function of the worker; nothing here is Gmail's real behaviour beyond the shapes.
import type { Fake } from "../../../packages/google-suite/live/fake.ts";

interface Header {
  name: string;
  value: string;
}
interface Stored {
  id: string;
  threadId: string;
  labelIds: string[];
  internalDate: string;
  snippet: string;
  payload: Record<string, unknown> & { headers: Header[] };
}
interface Mailbox {
  messages: Map<string, Stored>;
  drafts: Map<string, Stored>;
  filters: Map<string, Record<string, unknown>>;
  labels: { id: string; name: string; type: "system" | "user" }[];
  next: number;
}

const b64 = (text: string) => Buffer.from(text, "utf-8").toString("base64url");

const seed = (account: string): Mailbox => {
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
    drafts: new Map(),
    filters: new Map(),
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

const boxes = new Map<string, Mailbox>();
const boxOf = (account: string) => {
  const found = boxes.get(account) ?? seed(account);
  boxes.set(account, found);
  return found;
};

const ok = (body: unknown) => ({ body, status: 200 });
const notFound = () => ({
  body: { error: { code: 404, message: "Requested entity was not found." } },
  status: 404,
});
const headerOf = (message: Stored, name: string) =>
  message.payload.headers.find(
    (each) => each.name.toLowerCase() === name.toLowerCase()
  )?.value ?? "";

/** The headers of a raw message, as Gmail would read them; enough for a draft's summary. */
const fromRaw = (box: Mailbox, raw: string, threadId?: string): Stored => {
  const text = Buffer.from(raw, "base64url").toString("utf-8");
  const head = (text.split("\r\n\r\n")[0] ?? "").replaceAll("\r\n ", " ");
  const headers = head.split("\r\n").map((line) => {
    const colon = line.indexOf(":");
    return { name: line.slice(0, colon), value: line.slice(colon + 2) };
  });
  const id = `m-new-${(box.next += 1)}`;
  return {
    id,
    internalDate: String(Date.now()),
    labelIds: ["DRAFT"],
    payload: { headers, mimeType: "text/plain" },
    snippet: "",
    threadId: threadId ?? `t-new-${id}`,
  };
};

const matches = (message: Stored, q: string) =>
  q.split(/\s+/u).every((term) => {
    if (term === "" || term.startsWith("newer_than:")) {
      return true;
    }
    if (term === "is:unread") {
      return message.labelIds.includes("UNREAD");
    }
    if (term.startsWith("from:")) {
      return headerOf(message, "From")
        .toLowerCase()
        .includes(term.slice(5).toLowerCase());
    }
    return JSON.stringify(message).toLowerCase().includes(term.toLowerCase());
  });

const relabel = (message: Stored, add: string[], remove: string[]) => {
  message.labelIds = [
    ...new Set([
      ...message.labelIds.filter((each) => !remove.includes(each)),
      ...add,
    ]),
  ];
};

// What the worker sent, read without trusting its shape.
const field = (body: unknown, key: string): unknown =>
  typeof body === "object" && body !== null
    ? Reflect.get(body, key)
    : undefined;
const strings = (body: unknown, key: string): string[] => {
  const value = field(body, key);
  return Array.isArray(value)
    ? value.filter((each): each is string => typeof each === "string")
    : [];
};
const text = (body: unknown, key: string): string | undefined => {
  const value = field(body, key);
  return typeof value === "string" ? value : undefined;
};

const NO_CONTENT = { body: null, status: 204 };

const trash = (message: Stored, verb: string | undefined, body: unknown) => {
  if (verb === "modify") {
    relabel(
      message,
      strings(body, "addLabelIds"),
      strings(body, "removeLabelIds")
    );
  } else if (verb === "trash") {
    relabel(message, ["TRASH"], []);
  } else if (verb === "untrash") {
    relabel(message, [], ["TRASH"]);
  }
};

type Request = Parameters<Fake["answer"]>[0];
type Route = (
  box: Mailbox,
  parts: (string | undefined)[],
  request: Request
) => Answer | undefined;
type Answer = NonNullable<ReturnType<Fake["answer"]>>;

const messages: Route = (
  box,
  [, id, verb, attachment],
  { body, method, query }
) => {
  if (id === undefined && method === "GET") {
    const found = [...box.messages.values()]
      .filter(
        (each) =>
          !each.labelIds.includes("TRASH") && matches(each, query?.q ?? "")
      )
      .filter(
        (each) =>
          query?.labelIds === undefined ||
          each.labelIds.includes(query.labelIds)
      )
      .toSorted((a, b) => Number(b.internalDate) - Number(a.internalDate))
      .slice(0, Number(query?.maxResults ?? 100));
    return ok({
      messages: found.map((each) => ({ id: each.id, threadId: each.threadId })),
      resultSizeEstimate: found.length,
    });
  }
  if (id === "batchModify") {
    for (const each of strings(body, "ids")) {
      const message = box.messages.get(each);
      if (message !== undefined) {
        trash(message, "modify", body);
      }
    }
    return NO_CONTENT;
  }
  const message = box.messages.get(id ?? "");
  if (message === undefined) {
    return notFound();
  }
  if (verb === "attachments") {
    return attachment === "att-csv"
      ? ok({ data: b64("item,cost\nsoil,12\n"), size: 18 })
      : ok({ data: b64("%PDF-1.4"), size: 52_000 });
  }
  trash(message, verb, body);
  return ok(
    query?.format === "metadata"
      ? { ...message, payload: { headers: message.payload.headers } }
      : message
  );
};

const threads: Route = (box, [, id, verb], { body }) => {
  const thread = [...box.messages.values()].filter(
    (each) => each.threadId === id
  );
  if (thread.length === 0) {
    return notFound();
  }
  for (const message of thread) {
    trash(message, verb, body);
  }
  return verb === undefined
    ? ok({
        id,
        messages: thread.toSorted(
          (a, b) => Number(a.internalDate) - Number(b.internalDate)
        ),
      })
    : ok({ id });
};

const labels: Route = (box, [, id]) => {
  if (id === undefined) {
    return ok({ labels: box.labels });
  }
  const label = box.labels.find((each) => each.id === id);
  const having = [...box.messages.values()].filter((each) =>
    each.labelIds.includes(id)
  );
  return label === undefined
    ? notFound()
    : ok({
        ...label,
        messagesTotal: having.length,
        messagesUnread: having.filter((each) =>
          each.labelIds.includes("UNREAD")
        ).length,
      });
};

const settings: Route = (box, [, what, id], { account, body, method }) => {
  if (what === "sendAs") {
    return ok({
      sendAs: [
        {
          displayName: account,
          isDefault: true,
          isPrimary: true,
          sendAsEmail: `${account}@example.com`,
        },
        {
          displayName: `${account} team`,
          sendAsEmail: `team-${account}@example.com`,
          verificationStatus: "accepted",
        },
      ],
    });
  }
  if (method === "POST") {
    const created = {
      action: field(body, "action"),
      criteria: field(body, "criteria"),
      id: `f${(box.next += 1)}`,
    };
    box.filters.set(created.id, created);
    return ok(created);
  }
  if (method === "DELETE") {
    return box.filters.delete(id ?? "") ? NO_CONTENT : notFound();
  }
  return ok({ filter: [...box.filters.values()] });
};

const drafts: Route = (box, [, id], { body, method }) => {
  if (id === undefined && method === "POST") {
    const message = field(body, "message");
    const draft = fromRaw(
      box,
      text(message, "raw") ?? "",
      text(message, "threadId")
    );
    const draftId = `r${(box.next += 1)}`;
    box.drafts.set(draftId, draft);
    return ok({
      id: draftId,
      message: { id: draft.id, labelIds: ["DRAFT"], threadId: draft.threadId },
    });
  }
  if (id === undefined) {
    return ok({
      drafts: [...box.drafts.entries()].map(([each, draft]) => ({
        id: each,
        message: { id: draft.id, threadId: draft.threadId },
      })),
    });
  }
  const draftId = id === "send" ? (text(body, "id") ?? "") : id;
  const draft = box.drafts.get(draftId);
  if (draft === undefined) {
    return notFound();
  }
  if (id === "send") {
    box.drafts.delete(draftId);
    draft.labelIds = ["SENT"];
    box.messages.set(draft.id, draft);
    return ok({ id: draft.id, labelIds: ["SENT"], threadId: draft.threadId });
  }
  if (method === "DELETE") {
    box.drafts.delete(draftId);
    return NO_CONTENT;
  }
  return ok({ id: draftId, message: draft });
};

const ROUTES: Readonly<Record<string, Route>> = {
  drafts,
  labels,
  messages,
  settings,
  threads,
};

const fake: Fake = {
  answer: (request) => {
    const parts = request.path
      .replace(/^\/gmail\/v1\/users\/me/u, "")
      .split("/")
      .filter((each) => each !== "");
    const route = ROUTES[parts[0] ?? ""];
    return route?.(boxOf(request.account), parts, request);
  },
  service: "gmail",
};

export default fake;
