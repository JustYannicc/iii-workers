// Reading mail: lists, searches across accounts, messages and conversations as text, attachments.
import { byRoute, onItsWay } from "connect/tools";
import { Effect, Schema } from "effect";
import { everyAccount } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import { bodyOf, charsetIn, textOf } from "./body.ts";
import {
  getAttachment,
  getMessage,
  getOriginal,
  listMessages,
  readMessage,
  readThread,
  searchMessages,
} from "./contracts.ts";
import type { Message, ReadMessage } from "./contracts.ts";
import {
  AT_ONCE,
  everyHeader,
  header,
  ME,
  Message as GmailMessage,
  MessageList,
  PartBody,
  Thread,
} from "./google.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { searchByTools } from "./tools.ts";
import { startOf } from "./words.ts";

/** A message as a person scans it in a list. */
export const summaryOf = (message: GmailMessage): Message => {
  const headers = message.payload?.headers ?? [];
  return {
    date: header(headers, "Date"),
    from: header(headers, "From"),
    id: message.id,
    label_ids: message.labelIds ?? [],
    received_at: new Date(Number(message.internalDate ?? "0")).toISOString(),
    snippet: message.snippet ?? "",
    subject: header(headers, "Subject"),
    thread_id: message.threadId,
    to: header(headers, "To"),
  };
};

/** A message as a person reads it, its text cut at maxBodyChars or earlier if already given. */
export const readOf = (
  message: GmailMessage,
  maxBodyChars: number,
  alreadyGiven?: string
): ReadMessage => {
  const { attachments, text } = bodyOf(message.payload);
  // A draft can have a different plain text. Shorten only an exact copy of sendable.text.
  const most =
    text === alreadyGiven ? Math.min(500, maxBodyChars) : maxBodyChars;
  const headers = message.payload?.headers ?? [];
  return {
    ...summaryOf(message),
    attachments,
    cc: header(headers, "Cc"),
    reply_to: everyHeader(headers, "Reply-To").join(", ") || null,
    text: startOf(text, most),
    truncated: text.length > most,
  };
};

const MESSAGE = `${ME}/messages/{id}`;

const fetchMessage = (
  account: string | undefined,
  id: string,
  format: "full" | "metadata"
) =>
  service
    .send({
      account,
      method: "GET",
      params: { id },
      path: MESSAGE,
      query: { format },
    })
    .pipe(service.as(GmailMessage));

const list = (
  account: string | undefined,
  query: {
    labelIds?: string | undefined;
    maxResults: number;
    pageToken?: string | undefined;
    q?: string | undefined;
  }
) =>
  service
    .send({ account, method: "GET", path: `${ME}/messages`, query })
    .pipe(service.as(MessageList));

export const listMessagesLive = implement(listMessages, (input) =>
  list(input.account, {
    labelIds: input.label_id,
    maxResults: input.limit ?? 20,
    pageToken: input.page_token,
    q: input.query,
  }).pipe(
    Effect.map((found) => ({
      messages: (found.messages ?? []).map((message) => ({
        id: message.id,
        thread_id: message.threadId,
      })),
      next_page_token: found.nextPageToken ?? null,
    }))
  )
);

export const getMessageLive = implement(getMessage, ({ account, id }) =>
  fetchMessage(account, id, "metadata").pipe(Effect.map(summaryOf))
);

/** The messages a search finds in one account. */
const searchByApi = (
  account: string | undefined,
  query: string,
  limit: number
) =>
  list(account, { maxResults: limit, q: query }).pipe(
    Effect.flatMap((found) =>
      Effect.forEach(
        found.messages ?? [],
        (each) => fetchMessage(account, each.id, "metadata"),
        { concurrency: AT_ONCE }
      ).pipe(
        Effect.map((messages) => ({
          left_out: [],
          messages: messages.map(summaryOf),
          // The limit was reached, and Google has more.
          more_pages: found.nextPageToken !== undefined,
        }))
      )
    )
  );

export const searchMessagesLive = implement(searchMessages, (input) =>
  Effect.gen(function* search() {
    const log = yield* EvlogLogger;
    const { searchLimit } = yield* settings.get;
    const { missed, results } = yield* everyAccount(
      service.id,
      input.account,
      (account) => {
        const limit = input.limit ?? searchLimit;
        return byRoute({
          api: () => searchByApi(account, input.query, limit),
          tools: () => searchByTools(account, input.query, limit),
        }).pipe(onItsWay(service, account));
      }
    );
    const messages = results
      .flatMap(({ account, value }) =>
        value.messages.map((message) => ({ account, ...message }))
      )
      .toSorted((a, b) => b.received_at.localeCompare(a.received_at));
    const incomplete = results.flatMap(
      ({ account, value: { left_out, more_pages } }) =>
        left_out.length > 0 || more_pages
          ? [{ account, left_out, more_pages }]
          : []
    );
    log.set({ gmail: { found: messages.length } });
    return {
      messages,
      missed,
      ...(incomplete.length > 0 && { incomplete }),
    };
  })
);

export const readMessageLive = implement(readMessage, ({ account, id }) =>
  Effect.gen(function* read() {
    const { maxBodyChars } = yield* settings.get;
    const message = yield* fetchMessage(account, id, "full");
    const shaped = readOf(message, maxBodyChars);
    const log = yield* EvlogLogger;
    log.set({
      gmail: {
        attachments: shaped.attachments.length,
        truncated: shaped.truncated,
      },
    });
    return shaped;
  })
);

export const readThreadLive = implement(readThread, ({ account, id }) =>
  Effect.gen(function* read() {
    const { maxBodyChars } = yield* settings.get;
    const thread = yield* service
      .send({
        account,
        method: "GET",
        params: { id },
        path: `${ME}/threads/{id}`,
        query: { format: "full" },
      })
      .pipe(service.as(Thread));
    // Gmail lists a thread's messages oldest first.
    const messages = (thread.messages ?? []).map((each) =>
      readOf(each, maxBodyChars)
    );
    const log = yield* EvlogLogger;
    log.set({ gmail: { messages: messages.length } });
    return { id: thread.id, messages };
  })
);

/** Files whose bytes are text, so they can travel as text. */
const isText = (mime: string) => {
  const base = (mime.split(";")[0] ?? "").trim().toLowerCase();
  return (
    base.startsWith("text/") ||
    /^application\/(?:json|xml|csv|javascript|x-yaml|yaml|x-ndjson|ld\+json|rtf|x-sh)$/u.test(
      base
    ) ||
    /\+(?:json|xml)$/u.test(base)
  );
};

/** One attachment's bytes, as Gmail sends them inside its JSON answer. */
export const attachmentBytes = (
  account: string | undefined,
  messageId: string,
  attachmentId: string
) =>
  service
    .send({
      account,
      method: "GET",
      params: { attachmentId, id: messageId },
      path: `${MESSAGE}/attachments/{attachmentId}`,
    })
    .pipe(
      service.as(PartBody),
      Effect.map((body) => Buffer.from(body.data ?? "", "base64url"))
    );

export const getAttachmentLive = implement(getAttachment, (input) =>
  Effect.gen(function* get() {
    const log = yield* EvlogLogger;
    const { maxAttachmentMegabytes, maxBodyChars } = yield* settings.get;
    const bytes = yield* attachmentBytes(
      input.account,
      input.message_id,
      input.attachment_id
    );
    const text = isText(input.mime_type);
    const fits = bytes.length <= maxAttachmentMegabytes * 1024 * 1024;
    log.set({ gmail: { fits, size: bytes.length, text } });
    const decoded = text ? textOf(bytes, charsetIn(input.mime_type)) : null;
    return {
      data: fits ? bytes.toString("base64") : null,
      mime_type: input.mime_type,
      note: fits
        ? null
        : `The file is ${bytes.length} bytes, more than the maxAttachmentMegabytes setting (${maxAttachmentMegabytes}).`,
      size: bytes.length,
      text: decoded === null ? null : startOf(decoded, maxBodyChars),
      truncated: decoded !== null && decoded.length > maxBodyChars,
    };
  })
);

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get (format=raw)
export const getOriginalLive = implement(getOriginal, ({ account, id }) =>
  Effect.gen(function* original() {
    const { maxBodyChars } = yield* settings.get;
    const message = yield* service
      .send({
        account,
        method: "GET",
        params: { id },
        path: MESSAGE,
        query: { format: "raw" },
      })
      .pipe(service.as(Schema.Struct({ raw: Schema.String })));
    const bytes = Buffer.from(message.raw, "base64url");
    const text = bytes.toString("utf-8");
    return {
      raw: startOf(text, maxBodyChars),
      size: bytes.length,
      truncated: text.length > maxBodyChars,
    };
  })
);
