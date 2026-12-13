import { ServiceRefused } from "connect/service";
// Drafts: created, replaced, read, listed, sent and deleted. A draft's message is composed in
// compose.ts; a 404 on a draft is DraftNotFound, so a caller can tell "gone" from a refusal.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import type { Compose } from "./compose-contracts.ts";
import { prepare } from "./compose.ts";
import {
  createDraft,
  deleteDraft,
  DraftNotFound,
  getDraft,
  listDrafts,
  sendDraft,
  updateDraft,
} from "./contracts.ts";
import { AT_ONCE, Draft, DraftList, ME, Message } from "./google.ts";
import { readOf, summaryOf } from "./messages.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { messageRequest } from "./upload.ts";

const DRAFT = `${ME}/drafts/{id}`;

/** Gmail's 404 for a draft is the draft being gone; every other refusal stays what it is. */
const gone =
  (id: string) =>
  <E>(error: E): E | DraftNotFound =>
    error instanceof ServiceRefused && error.status === 404
      ? new DraftNotFound({ id })
      : error;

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
              id: draft.id,
              message: summaryOf(draft.message),
            }))
          ),
      { concurrency: AT_ONCE }
    );
    return { drafts, next_page_token: found.nextPageToken ?? null };
  })
);

const sent = (message: typeof Message.Type) => ({
  id: message.id,
  label_ids: message.labelIds ?? [],
  thread_id: message.threadId,
});

const noted = (fields: Record<string, string>) =>
  Effect.gen(function* note() {
    const log = yield* EvlogLogger;
    log.set({ gmail: fields });
  });

/** A new draft of the composed message. */
export const newDraft = (input: Compose) =>
  Effect.gen(function* create() {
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

/** The draft, as far as telling that it is there: DraftNotFound when it is gone. */
export const draftThere = (account: string | undefined, id: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { id },
      path: DRAFT,
      query: { format: "minimal" },
    })
    .pipe(Effect.mapError(gone(id)), Effect.asVoid);

export const createDraftLive = implement(createDraft, newDraft);

export const sendDraftLive = implement(sendDraft, ({ account, id }) =>
  service
    // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/send
    .send({ account, body: { id }, method: "POST", path: `${ME}/drafts/send` })
    .pipe(
      Effect.mapError(gone(id)),
      service.as(Message),
      Effect.tap((message) => noted({ draft_id: id, message_id: message.id })),
      Effect.map(sent)
    )
);

export const deleteDraftLive = implement(deleteDraft, ({ account, id }) =>
  service
    .send({
      account,
      method: "DELETE",
      params: { id },
      path: DRAFT,
    })
    .pipe(
      Effect.mapError(gone(id)),
      Effect.tap(() => noted({ draft_id: id })),
      Effect.as({ id })
    )
);

export const updateDraftLive = implement(updateDraft, ({ id, ...input }) =>
  Effect.gen(function* update() {
    const message = yield* prepare(input);
    const thread =
      message.threadId === undefined ? {} : { threadId: message.threadId };
    // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/update
    const draft = yield* service
      .send(
        messageRequest({
          account: input.account,
          json: (raw) => ({ id, message: { raw, ...thread } }),
          metadata: { id, message: thread },
          method: "PUT",
          params: { id },
          path: DRAFT,
          raw: message.raw,
        })
      )
      .pipe(Effect.mapError(gone(id)), service.as(Draft));
    yield* noted({ draft_id: draft.id, message_id: draft.message.id });
    return {
      id: draft.id,
      message_id: draft.message.id,
      thread_id: draft.message.threadId,
    };
  })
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
    return { id: draft.id, message: readOf(draft.message, maxBodyChars) };
  })
);
