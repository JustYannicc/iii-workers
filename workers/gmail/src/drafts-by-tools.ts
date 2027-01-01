// A draft has its own id. Only messageId names the mail inside it, which changes with every edit.
import { Effect, Schema } from "effect";
import { readHtml } from "google-suite/html-text";

import { DraftNotFound } from "./compose-contracts.ts";
import type { listDrafts } from "./contracts.ts";
import { hiddenIn } from "./hidden-parts.ts";
import { checkedSummary, readMail } from "./read-by-tools.ts";
import { saysGone } from "./send-by-tools.ts";
import {
  listAnswer,
  gmailTools,
  Page,
  pageOf,
  Envelope,
  unreadable,
} from "./tools.ts";

const Draft = Schema.Struct({
  ...Envelope,
  htmlBody: Schema.optionalKey(Schema.String),
  messageId: Schema.optionalKey(Schema.String),
});
const Drafts = listAnswer({
  ...Page,
  drafts: Schema.optionalKey(Schema.Array(Draft)),
});

const fetchDraft = (
  account: string | undefined,
  id: string,
  messageFormat: "MINIMAL" | "FULL_CONTENT"
) =>
  gmailTools
    .callTool(
      "get_draft",
      { account, arguments: { draftId: id, messageFormat } },
      Draft
    )
    .pipe(
      Effect.filterOrFail(
        (draft) => draft.id === id,
        () => unreadable("Gmail returned a different draft.")
      )
    );

const mailOf = (draft: typeof Draft.Type) => ({
  ...draft,
  id: draft.messageId ?? "",
});

export const draftsByTools = (input: typeof listDrafts.input.Type) =>
  Effect.gen(function* list() {
    const { account, limit = 20, page_token, query } = input;
    const found = yield* gmailTools.callTool(
      "list_drafts",
      {
        account,
        arguments: {
          pageSize: limit,
          ...(page_token !== undefined && { pageToken: page_token }),
          ...(query !== undefined && { query }),
          view: "DRAFT_VIEW_FULL",
        },
      },
      Drafts
    );
    const drafts = yield* Effect.all(
      (found.drafts ?? []).map((row) =>
        Effect.gen(function* listed() {
          // The list does not promise a message id. Use one whole answer even if the draft changed.
          const draft =
            row.messageId !== undefined &&
            row.threadId !== undefined &&
            row.date !== undefined
              ? row
              : yield* fetchDraft(account, row.id, "MINIMAL");
          const message = yield* checkedSummary(mailOf(draft));
          return { deletable: null, id: draft.id, message };
        })
      )
    );
    return { drafts, ...pageOf(found) };
  });

export const draftByTools = (
  account: string | undefined,
  id: string,
  most: number
) =>
  Effect.gen(function* get() {
    const draft = yield* fetchDraft(account, id, "FULL_CONTENT").pipe(
      Effect.mapError((why) =>
        saysGone(why) ? new DraftNotFound({ id }) : why
      )
    );
    const html = draft.htmlBody ?? null;
    const leftOut = html !== null && html.length > most;
    const converted =
      draft.plaintextBody === undefined && html !== null
        ? readHtml(html)
        : undefined;
    const text = draft.plaintextBody ?? converted?.text;
    const message = yield* readMail(
      {
        ...mailOf(draft),
        ...(text !== undefined && { plaintextBody: text }),
      },
      most
    );
    return {
      deletable: null,
      files: [],
      hidden_parts: html === null ? [] : hiddenIn(html),
      html: leftOut ? null : html,
      html_left_out: leftOut,
      id,
      message:
        converted?.isTooMuch === true
          ? { ...message, truncated: true }
          : message,
      not_sendable: "not_shown_whole" as const,
      sendable: null,
    };
  });
