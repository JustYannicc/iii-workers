// Gmail in memory, per account, answering in the shapes Google documents, for a proof on a local
// engine with packages/google-suite/live/stand-in.ts. Enough of each route to exercise every
// function of the worker; nothing here is Gmail's real behaviour beyond the shapes.
import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import { b64, seed } from "./fake-seed.ts";
import type { Happened, Mailbox, Stored } from "./fake-seed.ts";
import { answerSettings } from "./fake-settings.ts";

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

const HISTORY_FROM = 100;
const historyIdOf = (box: Mailbox) => String(HISTORY_FROM + box.history.length);
const refOf = ({ id, labelIds, threadId }: Stored) => ({
  id,
  labelIds,
  threadId,
});
const record = (box: Mailbox, what: Omit<Happened, "id">) => {
  const id = String(HISTORY_FROM + box.history.length + 1);
  box.history.push({ ...what, id });
};

const relabel = (
  box: Mailbox,
  message: Stored,
  add: string[],
  remove: string[]
) => {
  const added = add.filter((each) => !message.labelIds.includes(each));
  const removed = remove.filter((each) => message.labelIds.includes(each));
  message.labelIds = [
    ...new Set([
      ...message.labelIds.filter((each) => !remove.includes(each)),
      ...add,
    ]),
  ];
  const ref = refOf(message);
  if (added.length > 0) {
    record(box, { labelsAdded: [{ labelIds: added, message: ref }] });
  }
  if (removed.length > 0) {
    record(box, { labelsRemoved: [{ labelIds: removed, message: ref }] });
  }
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

const trash = (
  box: Mailbox,
  message: Stored,
  verb: string | undefined,
  body: unknown
) => {
  if (verb === "modify") {
    relabel(
      box,
      message,
      strings(body, "addLabelIds"),
      strings(body, "removeLabelIds")
    );
  } else if (verb === "trash") {
    relabel(box, message, ["TRASH"], []);
  } else if (verb === "untrash") {
    relabel(box, message, [], ["TRASH"]);
  }
};

type Request = Parameters<Fake["answer"]>[0];
type Route = (
  box: Mailbox,
  parts: (string | undefined)[],
  request: Request
) => Answer | undefined;
type Answer = NonNullable<ReturnType<Fake["answer"]>>;

/** A message sent, imported or inserted: kept with the labels it gets. */
const placed = (
  box: Mailbox,
  verb: string | undefined,
  body: unknown
): ReturnType<typeof ok> | undefined => {
  // An insert posts to the collection itself.
  if (verb !== "send" && verb !== "import" && verb !== undefined) {
    return undefined;
  }
  const message = fromRaw(box, text(body, "raw") ?? "");
  message.labelIds = verb === "send" ? ["SENT"] : strings(body, "labelIds");
  box.messages.set(message.id, message);
  record(box, { messagesAdded: [{ message: refOf(message) }] });
  return ok({
    id: message.id,
    labelIds: message.labelIds,
    threadId: message.threadId,
  });
};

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
  const put = method === "POST" ? placed(box, id, body) : undefined;
  if (put !== undefined) {
    return put;
  }
  if (id === "batchModify") {
    for (const each of strings(body, "ids")) {
      const message = box.messages.get(each);
      if (message !== undefined) {
        trash(box, message, "modify", body);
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
  trash(box, message, verb, body);
  if (query?.format === "raw") {
    const lines = message.payload.headers.map(
      (each) => `${each.name}: ${each.value}`
    );
    return ok({
      id: message.id,
      raw: b64(`${lines.join("\r\n")}\r\n\r\n${message.snippet}`),
      threadId: message.threadId,
    });
  }
  return ok(
    query?.format === "metadata"
      ? { ...message, payload: { headers: message.payload.headers } }
      : message
  );
};

const threads: Route = (box, [, id, verb], { body }) => {
  if (id === undefined) {
    const byThread = new Map<string, Stored>();
    for (const message of box.messages.values()) {
      byThread.set(message.threadId, message);
    }
    return ok({
      threads: [...byThread.values()].map((each) => ({
        historyId: "100",
        id: each.threadId,
        snippet: each.snippet,
      })),
    });
  }
  const thread = [...box.messages.values()].filter(
    (each) => each.threadId === id
  );
  if (thread.length === 0) {
    return notFound();
  }
  for (const message of thread) {
    trash(box, message, verb, body);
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

const labels: Route = (box, [, id], { body, method }) => {
  if (id === undefined && method === "POST") {
    const made = {
      id: `Label_${(box.next += 1)}`,
      name: text(body, "name") ?? "",
      type: "user" as const,
    };
    box.labels.push(made);
    return ok(made);
  }
  if (id === undefined) {
    return ok({ labels: box.labels });
  }
  const label = box.labels.find((each) => each.id === id);
  if (label !== undefined && method === "DELETE") {
    box.labels.splice(box.labels.indexOf(label), 1);
    return NO_CONTENT;
  }
  if (label !== undefined && method === "PATCH") {
    label.name = text(body, "name") ?? label.name;
    return ok(label);
  }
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

const settings: Route = (box, [, what, id, ...rest], request) => {
  const { body, method } = request;
  const kept = answerSettings(box.settings, [what, id, ...rest], request);
  if (kept !== undefined) {
    return kept;
  }
  if (what !== "filters") {
    return notFound();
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
  if (id !== undefined) {
    const filter = box.filters.get(id);
    return filter === undefined ? notFound() : ok(filter);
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
  if (method === "PUT") {
    const message = field(body, "message");
    const replaced = fromRaw(box, text(message, "raw") ?? "", draft.threadId);
    box.drafts.set(draftId, replaced);
    return ok({ id: draftId, message: replaced });
  }
  return ok({ id: draftId, message: draft });
};

const profile: Route = (box, _, { account }) =>
  ok({
    emailAddress: `${account}@example.com`,
    historyId: historyIdOf(box),
    messagesTotal: box.messages.size,
    threadsTotal: new Set(
      [...box.messages.values()].map((each) => each.threadId)
    ).size,
  });

const history: Route = (box, _, { query }) => {
  const since = Number(query?.startHistoryId ?? 0);
  // Gmail answers 404 for an id older than what it keeps; here, one from before the mailbox.
  if (since < HISTORY_FROM) {
    return notFound();
  }
  const kinds = query?.historyTypes === "messageAdded" ? "messagesAdded" : "";
  const found = box.history.filter(
    (each) => Number(each.id) > since && (kinds === "" || kinds in each)
  );
  const historyId = historyIdOf(box);
  // Gmail leaves history out when nothing changed.
  return ok(found.length === 0 ? { historyId } : { history: found, historyId });
};

const watch: Route = (box) =>
  ok({
    expiration: String(Date.parse("2026-12-15T09:00:00Z")),
    historyId: historyIdOf(box),
  });

const ROUTES: Readonly<Record<string, Route>> = {
  history,
  profile,
  stop: () => NO_CONTENT,
  watch,
  drafts,
  labels,
  messages,
  settings,
  threads,
};

/** A MIME part's content: what follows its blank line. */
const contentOf = (part: string | undefined) =>
  (part ?? "")
    .slice((part ?? "").indexOf("\r\n\r\n") + 4)
    .replace(/\r\n$/u, "");

/**
 * An upload (multipart/related: JSON metadata, then the message) as the JSON request it stands
 * for, with the message as `raw` where the JSON request carries it.
 */
const fromUpload = (request: Request): Request => {
  if (
    !request.path.startsWith("/upload/") ||
    request.body_base64 === undefined
  ) {
    return request;
  }
  const boundary =
    /boundary="?(?<b>[^";\s]+)"?/u.exec(request.content_type ?? "")?.groups
      ?.b ?? "";
  const parts = Buffer.from(request.body_base64, "base64")
    .toString("latin1")
    .split(`--${boundary}`);
  const metadata: unknown = JSON.parse(contentOf(parts[1]) || "{}");
  const raw = Buffer.from(contentOf(parts[2]), "latin1").toString("base64url");
  const inner = field(metadata, "message");
  return {
    ...request,
    body:
      inner === undefined
        ? {
            ...(typeof metadata === "object" && metadata !== null
              ? metadata
              : {}),
            raw,
          }
        : {
            ...(typeof metadata === "object" && metadata !== null
              ? metadata
              : {}),
            message: {
              ...(typeof inner === "object" && inner !== null ? inner : {}),
              raw,
            },
          },
    path: request.path.slice("/upload".length),
  };
};

const fake: Fake = {
  answer: (upload) => {
    const request = fromUpload(upload);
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
