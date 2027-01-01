// Google supplies the text and attachment metadata separately. No MIME body or Reply-To is available.
import type { UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";

import type { listThreads, Message, ReadMessage } from "./contracts.ts";
import {
  cannot,
  gmailTools,
  PAGE,
  pageOf,
  summaryOf,
  listAnswer,
  Page,
  ToolMessage,
  unreadable,
  written,
} from "./tools.ts";
import { startOf } from "./words.ts";

const File = Schema.Struct({
  filename: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
  mimeType: Schema.optionalKey(Schema.String),
  partId: Schema.optionalKey(Schema.String),
});
const Mail = Schema.Struct({
  ...ToolMessage.fields,
  attachmentIds: Schema.optionalKey(Schema.Array(Schema.String)),
  attachments: Schema.optionalKey(Schema.Array(File)),
});
const Conversation = Schema.Struct({
  id: Schema.String,
  messageCount: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
  ),
  messages: Schema.optionalKey(Schema.Array(Mail)),
});

/** Required by the worker even when Google leaves them out. Never substitute the epoch or another id. */
export const checkedSummary = (
  mail: typeof Mail.Type,
  threadId = mail.threadId
): Effect.Effect<Message, UnexpectedAnswer> => {
  if (
    mail.id === "" ||
    threadId === undefined ||
    threadId === "" ||
    (mail.threadId !== undefined && mail.threadId !== threadId)
  ) {
    return Effect.fail(
      unreadable("Gmail did not identify the message and its conversation.")
    );
  }
  const time =
    mail.internalDate === undefined
      ? Date.parse(mail.date ?? "")
      : Number(mail.internalDate);
  if (
    (mail.internalDate !== undefined && !/^-?\d+$/u.test(mail.internalDate)) ||
    Number.isNaN(new Date(time).getTime())
  ) {
    return Effect.fail(
      unreadable("Gmail gave no readable time for this message.")
    );
  }
  return Effect.succeed(summaryOf(threadId, mail));
};

export const readMail = (
  mail: typeof Mail.Type,
  most: number,
  threadId = mail.threadId
) =>
  checkedSummary(mail, threadId).pipe(
    Effect.map((summary): ReadMessage => {
      const text = mail.plaintextBody ?? "";
      const copies = mail.ccRecipients ?? [];
      // Neither attachment id is documented as an id for users.messages.attachments.get.
      const files = (mail.attachments ?? []).map(
        ({ filename, mimeType, partId }) => ({
          filename: filename ?? null,
          mime_type: mimeType ?? null,
          part_id: partId ?? null,
        })
      );
      for (
        let i = files.length;
        i < (mail.attachmentIds?.length ?? 0);
        i += 1
      ) {
        files.push({ filename: null, mime_type: null, part_id: null });
      }
      return {
        ...summary,
        attachments: [],
        ...(files.length > 0 && { attachments_without_size: files }),
        cc: copies.map(written(mail)).join(", ") || null,
        reply_to: null,
        reply_to_unknown: true,
        text: startOf(text, most),
        truncated:
          text.length > most ||
          (mail.plaintextBody === undefined && (mail.snippet ?? "") !== ""),
      };
    })
  );

export const messageByTools = (
  account: string | undefined,
  id: string,
  messageFormat: "MINIMAL" | "PLAIN_TEXT"
) =>
  gmailTools
    .callTool(
      "get_message",
      { account, arguments: { messageFormat, messageId: id } },
      Mail
    )
    .pipe(
      Effect.filterOrFail(
        (mail) => mail.id === id,
        () => unreadable("Gmail returned a different message.")
      )
    );

export const threadByTools = (
  account: string | undefined,
  id: string,
  most: number
) =>
  Effect.gen(function* thread() {
    const found = yield* gmailTools.callTool(
      "get_thread",
      { account, arguments: { messageFormat: "PLAIN_TEXT", threadId: id } },
      Conversation
    );
    if (found.id !== id) {
      return yield* unreadable("Gmail returned a different conversation.");
    }
    const messages = yield* Effect.all(
      (found.messages ?? []).map((mail) => readMail(mail, most, id))
    );
    const count = found.messageCount;
    return {
      drafts_excluded: true as const,
      id,
      messages,
      ...(count !== undefined &&
        count > messages.length && {
          messages_left_out: count - messages.length,
        }),
    };
  });

// In the summary view only the most recent snippet matters. Its message id may be absent.
const ThreadSummaries = listAnswer({
  ...Page,
  resultCountEstimate: Schema.optionalKey(Schema.String),
  threads: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.NonEmptyString,
        messages: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({ snippet: Schema.optionalKey(Schema.String) })
          )
        ),
      })
    )
  ),
});

export const listThreadsByTools = (input: typeof listThreads.input.Type) =>
  Effect.gen(function* list() {
    if (input.label_id !== undefined) {
      return yield* cannot(
        "Google's conversation search takes a label name in query, not a label_id."
      );
    }
    if (input.include_spam_trash === true) {
      return yield* cannot(
        "Google's conversation search cannot include Spam and Trash together."
      );
    }
    const { account, limit = 20, page_token, query } = input;
    if (limit > PAGE) {
      return yield* cannot(
        "Google's conversation search takes a limit of 50 at most. Use page_token to read the next page."
      );
    }
    const found = yield* gmailTools.callTool(
      "search_threads",
      {
        account,
        arguments: {
          pageSize: limit,
          ...(page_token !== undefined && { pageToken: page_token }),
          ...(query !== undefined && { query }),
          view: "THREAD_VIEW_SUMMARY",
        },
      },
      ThreadSummaries
    );
    return {
      ...pageOf(found),
      threads: (found.threads ?? []).map(({ id, messages }) => ({
        history_id: null,
        id,
        snippet: messages?.at(-1)?.snippet ?? "",
      })),
    };
  });
