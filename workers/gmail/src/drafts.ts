// Drafts: created, read, listed and sent; draft-changes.ts changes them, deletes.ts deletes them. A
// draft's message is composed in compose.ts; a 404 on a draft is DraftNotFound, so a caller can tell
// "gone" from a refusal.
import { onItsWay } from "connect/tools";
import { Effect } from "effect";
import { readHtml } from "google-suite/html-text";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { htmlOf, isReadWhole } from "./body.ts";
import type { Compose } from "./compose-contracts.ts";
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

export const DRAFT = `${ME}/drafts/{id}`;

export const listDraftsLive = implement(listDrafts, (input) =>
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
  })
);

export const noted = (fields: Record<string, string>) =>
  Effect.gen(function* note() {
    const log = yield* EvlogLogger;
    log.set({ gmail: fields });
  });

/** Fails with HasHiddenParts for HTML nobody could send from here, before anything is asked. */
export const withoutHidden = ({ html = "" }: Compose) => {
  const places = hiddenIn(html);
  const parts =
    places.length === 0 && readHtml(html).isTooMuch ? [TOO_MUCH] : places;
  return parts.length === 0
    ? Effect.void
    : Effect.fail(new HasHiddenParts({ parts }));
};

/** A new draft of the composed message. */
const newDraft = (input: Compose) =>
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
  takesAll(createDraft, input).pipe(Effect.andThen(newDraft(input)))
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

export const getDraftLive = implement(getDraft, ({ account, id }) =>
  Effect.gen(function* get() {
    const { maxBodyChars } = yield* settings.get;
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
      files: filesHeld(draft.message.payload),
      html: isLeftOut ? null : html,
      html_left_out: isLeftOut,
      hidden_parts: "hidden" in said ? (said.hidden ?? []) : [],
      id: draft.id,
      message: readOf(draft.message, maxBodyChars),
      not_sendable: said.why_not,
      sendable: said.sendable,
    };
  })
);
