// Reading mail: lists, searches across accounts, messages and conversations as text, attachments.
import { Effect } from "effect";
import { everyAccount } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import { bodyOf, charsetIn, textOf } from "./body.ts";
import {
  getAttachment,
  getMessage,
  listMessages,
  readMessage,
  readThread,
  searchMessages,
} from "./contracts.ts";
import type { Message, ReadMessage } from "./contracts.ts";
import {
  AT_ONCE,
  header,
  ME,
  Message as GmailMessage,
  MessageList,
  PartBody,
  Thread,
} from "./google.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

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

/** A message as a person reads it, its text cut at `most` characters. */
export const readOf = (message: GmailMessage, most: number): ReadMessage => {
  const { attachments, text } = bodyOf(message.payload);
  return {
    ...summaryOf(message),
    attachments,
    cc: header(message.payload?.headers ?? [], "Cc"),
    text: text.slice(0, most),
    truncated: text.length > most,
  };
};

const messagePath = (id: string) => `${ME}/messages/${encodeURIComponent(id)}`;

const fetchMessage = (
  account: string | undefined,
  id: string,
  format: "full" | "metadata"
) =>
  service
    .send({ account, method: "GET", path: messagePath(id), query: { format } })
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

export const searchMessagesLive = implement(searchMessages, (input) =>
  Effect.gen(function* search() {
    const log = yield* EvlogLogger;
    const { searchLimit } = yield* settings.get;
    const { missed, results } = yield* everyAccount(
      service.id,
      input.account,
      (account) =>
        list(account, {
          maxResults: input.limit ?? searchLimit,
          q: input.query,
        }).pipe(
          Effect.flatMap((found) =>
            Effect.forEach(
              found.messages ?? [],
              (each) => fetchMessage(account, each.id, "metadata"),
              { concurrency: AT_ONCE }
            )
          )
        )
    );
    const messages = results
      .flatMap(({ account, value }) =>
        value.map((message) => ({ account, ...summaryOf(message) }))
      )
      .toSorted((a, b) => b.received_at.localeCompare(a.received_at));
    log.set({ gmail: { found: messages.length } });
    return { messages, missed };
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
        path: `${ME}/threads/${encodeURIComponent(id)}`,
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

export const getAttachmentLive = implement(getAttachment, (input) =>
  Effect.gen(function* get() {
    const log = yield* EvlogLogger;
    const text = isText(input.mime_type);
    log.set({ gmail: { text } });
    // Other files are not fetched: their bytes could not be passed on.
    if (!text) {
      return {
        mime_type: input.mime_type,
        note: `A ${input.mime_type} file is not text, and its bytes cannot travel until connect carries binary answers. Open it in Gmail.`,
        size: null,
        text: null,
        truncated: false,
      };
    }
    const { maxBodyChars } = yield* settings.get;
    const body = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: `${messagePath(input.message_id)}/attachments/${encodeURIComponent(input.attachment_id)}`,
      })
      .pipe(service.as(PartBody));
    const bytes = Buffer.from(body.data ?? "", "base64url");
    const decoded = textOf(bytes, charsetIn(input.mime_type));
    log.set({ gmail: { size: body.size ?? bytes.length } });
    return {
      mime_type: input.mime_type,
      note: null,
      size: body.size ?? bytes.length,
      text: decoded.slice(0, maxBodyChars),
      truncated: decoded.length > maxBodyChars,
    };
  })
);
