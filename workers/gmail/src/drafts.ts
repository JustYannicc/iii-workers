// Drafts: created, read, listed and sent; draft-changes.ts changes them, deletes.ts deletes them. A
// draft's message is composed in compose.ts; a 404 on a draft is DraftNotFound, so a caller can tell
// "gone" from a refusal.
import { byRoute, onItsWay } from "connect/tools";
import { Effect } from "effect";
import { bytesOf, fitting, MOST_BYTES } from "google-suite/answer-size";
import { readHtml } from "google-suite/html-text";
import { callerConnection, EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { resolveAttachments } from "./attachments.ts";
import type { Ready } from "./attachments.ts";
import { exactSizes, htmlOf, isReadWhole } from "./body.ts";
import { prepare } from "./compose.ts";
import {
  createDraft,
  describeSendDraft,
  DraftNotFound,
  getDraft,
  HasHiddenParts,
  listDrafts,
  sendDraft,
} from "./contracts.ts";
import { deletableOf } from "./deletable.ts";
import { draftByTools, draftsByTools } from "./drafts-by-tools.ts";
import { filesHeld } from "./goes.ts";
import { AT_ONCE, Draft, DraftList, ME } from "./google.ts";
import { hiddenIn, TOO_MUCH } from "./hidden-parts.ts";
import { readOf, summaryOf } from "./messages.ts";
import { gone, lookFirst, sendApproved, untilTaken } from "./send-approved.ts";
import { onRoute } from "./send-by-tools.ts";
import { sendableOf } from "./sendable-now.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { takesAll } from "./takes.ts";
import { messageRequest } from "./upload.ts";
import { startOf } from "./words.ts";

export const DRAFT = `${ME}/drafts/{id}`;

const listByApi = (input: typeof listDrafts.input.Type) =>
  Effect.gen(function* list() {
    const found = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: `${ME}/drafts`,
        query: {
          maxResults: input.limit ?? 20,
          pageToken: input.page_token,
          q: input.query,
        },
      })
      .pipe(service.as(DraftList));
    const drafts = yield* Effect.forEach(
      found.drafts ?? [],
      (each) =>
        service
          .send({
            account: input.account,
            method: "GET",
            params: { id: each.id },
            path: DRAFT,
            query: { format: "metadata" },
          })
          .pipe(
            service.as(Draft),
            Effect.map((draft) => ({
              deletable: deletableOf(draft.message),
              id: draft.id,
              message: summaryOf(draft.message),
            }))
          ),
      { concurrency: AT_ONCE }
    );
    return { drafts, next_page_token: found.nextPageToken ?? null };
  });

export const listDraftsLive = implement(listDrafts, (input) =>
  byRoute({
    api: () => listByApi(input),
    tools: () => draftsByTools(input),
  }).pipe(onItsWay(service, input.account))
);

export const noted = (fields: Record<string, string>) =>
  Effect.gen(function* note() {
    const log = yield* EvlogLogger;
    log.set({ gmail: fields });
  });

/** Fails with HasHiddenParts for HTML nobody could send from here, before anything is asked. */
export const withoutHidden = ({ html = "" }: Ready) => {
  const places = hiddenIn(html);
  const parts =
    places.length === 0 && readHtml(html).isTooMuch ? [TOO_MUCH] : places;
  return parts.length === 0
    ? Effect.void
    : Effect.fail(new HasHiddenParts({ parts }));
};

/** A new draft of the composed message. */
const newDraft = (input: Ready) =>
  Effect.gen(function* create() {
    yield* withoutHidden(input);
    const message = yield* prepare(input);
    const thread =
      message.threadId === undefined ? {} : { threadId: message.threadId };
    const draft = yield* service
      .send(
        messageRequest({
          account: input.account,
          json: (raw) => ({ message: { raw, ...thread } }),
          metadata: { message: thread },
          method: "POST",
          path: `${ME}/drafts`,
          raw: message.raw,
        })
      )
      .pipe(service.as(Draft));
    yield* noted({ draft_id: draft.id, message_id: draft.message.id });
    return {
      id: draft.id,
      message_id: draft.message.id,
      thread_id: draft.message.threadId,
    };
  });

export const createDraftLive = implement(createDraft, (input) =>
  Effect.gen(function* create() {
    yield* takesAll(createDraft, input);
    const ready = yield* resolveAttachments(input, yield* callerConnection);
    return yield* newDraft(ready);
  })
);

export const sendDraftLive = implement(sendDraft, (input) =>
  Effect.gen(function* send() {
    yield* requirePersonApproval(sendDraft);
    const { account, id } = input;
    const answer = yield* untilTaken(
      onRoute.pipe(
        Effect.flatMap((route) =>
          sendApproved({
            account,
            approved: { sendable: input },
            id,
            ...route,
          })
        ),
        // Inside each try: connect may not know the way yet at the first.
        onItsWay(service, account)
      )
    );
    if (answer.result === "sent") {
      return answer.message;
    }
    if (answer.result === "draft_gone") {
      return yield* new DraftNotFound({ id });
    }
    return yield* Effect.fail(
      answer.result === "may_have_gone_out" ? lookFirst(answer.why) : answer.why
    );
  })
);
export const describeSendDraftLive = implementDescription(
  describeSendDraft,
  describeSendDraft.line
);

/** Keep the approval whole, then the editable HTML if it fits, then as much message text as fits. */
const fitDraft = (draft: typeof getDraft.output.Type) => {
  const { html, message } = draft;
  const withoutText = {
    ...draft,
    html: null,
    message: { ...message, text: "" },
  };
  const room = MOST_BYTES - bytesOf(JSON.stringify(withoutText));
  const extra = bytesOf(JSON.stringify(html)) - bytesOf("null");
  const omit = html !== null && extra > room;
  const most = fitting(
    message.text,
    message.text.length,
    room - (omit ? 0 : extra) + bytesOf('""')
  );
  return {
    ...draft,
    html: omit ? null : html,
    html_left_out: omit || draft.html_left_out,
    message:
      most < message.text.length
        ? { ...message, text: startOf(message.text, most), truncated: true }
        : message,
  };
};

const getByApi = (
  account: string | undefined,
  id: string,
  maxBodyChars: number
) =>
  Effect.gen(function* get() {
    const draft = yield* service
      .send({
        account,
        method: "GET",
        params: { id },
        path: DRAFT,
        query: { format: "full" },
      })
      .pipe(Effect.mapError(gone(id)), service.as(Draft));
    const said = sendableOf(draft.message);
    const html = htmlOf(draft.message.payload);
    // Gmail leaves a very long one out of its answer.
    const isLeftOut =
      html !== null &&
      (html.length > maxBodyChars || !isReadWhole(draft.message.payload));
    return {
      deletable: deletableOf(draft.message),
      ...exactSizes(draft.message.payload),
      files: filesHeld(draft.message.payload),
      html: isLeftOut ? null : html,
      html_left_out: isLeftOut,
      hidden_parts: "hidden" in said ? (said.hidden ?? []) : [],
      id: draft.id,
      message: readOf(draft.message, maxBodyChars, said.sendable?.text),
      not_sendable: said.why_not,
      sendable: said.sendable,
    };
  });

export const getDraftLive = implement(getDraft, ({ account, id }) =>
  settings.get.pipe(
    Effect.flatMap(({ maxBodyChars }) =>
      byRoute({
        api: () => getByApi(account, id, maxBodyChars),
        tools: () => draftByTools(account, id, maxBodyChars),
      })
    ),
    Effect.map(fitDraft),
    onItsWay(service, account)
  )
);
