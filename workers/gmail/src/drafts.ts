// Drafts: created, replaced, read, listed and sent; deletes.ts deletes them. A draft's message is composed in
// compose.ts; a 404 on a draft is DraftNotFound, so a caller can tell "gone" from a refusal.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { filesOf, htmlOf, isReadWhole, textAsWritten } from "./body.ts";
import type { Compose } from "./compose-contracts.ts";
import { counted, linesAsHtml, outgoingOf, prepare, rawOf } from "./compose.ts";
import {
  createDraft,
  describeSendDraft,
  DraftNotFound,
  FormattingGoes,
  getDraft,
  HasHiddenParts,
  listDrafts,
  NotHandedBack,
  NotKept,
  sendDraft,
  updateDraft,
} from "./contracts.ts";
import { deletableOf } from "./deletable.ts";
import { sendLine } from "./draft-send-contracts.ts";
import { formattingIn } from "./formatting.ts";
import {
  AT_ONCE,
  Draft,
  DraftList,
  header,
  ME,
  peopleHeader,
} from "./google.ts";
import { hiddenIn, TOO_MUCH } from "./hidden-parts.ts";
import { readHtml } from "./html-text.ts";
import { readOf, summaryOf } from "./messages.ts";
import { openIn, redrafted } from "./redraft.ts";
import { alone, gone, sendApproved } from "./send-approved.ts";
import { sendableOf } from "./sendable-now.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { describing, takesAll } from "./takes.ts";
import { messageRequest } from "./upload.ts";

const DRAFT = `${ME}/drafts/{id}`;
const RawDraft = Schema.Struct({
  message: Schema.Struct({ raw: Schema.String }),
});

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

const noted = (fields: Record<string, string>) =>
  Effect.gen(function* note() {
    const log = yield* EvlogLogger;
    log.set({ gmail: fields });
  });

/** Fails with HasHiddenParts for HTML nobody could send from here, before anything is asked. */
const withoutHidden = ({ html = "" }: Compose) => {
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
    yield* takesAll(sendDraft, input);
    const { account, id } = input;
    const answer = yield* sendApproved({
      account,
      approved: { sendable: input },
      id,
    });
    if (answer.result === "sent") {
      return answer.message;
    }
    return yield* Effect.fail(
      answer.result === "draft_gone" ? new DraftNotFound({ id }) : answer.why
    );
  })
);
export const describeSendDraftLive = describing(describeSendDraft, sendLine);

/** The message a change is about to destroy, or a refusal when Gmail does not give all of it. */
const beforeOf = Effect.fnUntraced(function* beforeOf(
  account: string | undefined,
  id: string
) {
  const { message } = yield* service
    .send({
      account,
      method: "GET",
      params: { id },
      path: DRAFT,
      query: { format: "full" },
    })
    .pipe(Effect.mapError(gone(id)), service.as(Draft));
  const { payload } = message;
  if (!isReadWhole(payload)) {
    return yield* new NotHandedBack({ id });
  }
  const written = (name: string) => header(payload?.headers ?? [], name);
  const people = (name: string) => peopleHeader(payload?.headers ?? [], name);
  return {
    bcc: people("Bcc"),
    cc: people("Cc"),
    files: filesOf(payload),
    from: written("From"),
    headers: payload?.headers ?? [],
    html: htmlOf(payload),
    subject: written("Subject"),
    text: textAsWritten(payload),
    thread_id: message.threadId,
    to: people("To"),
  };
});

/** The draft's message as it is written, byte by byte, and which message that is. */
const writtenOf = Effect.fnUntraced(function* writtenOf(
  account: string | undefined,
  id: string
) {
  const { message } = yield* service
    .send({
      account,
      method: "GET",
      params: { id },
      path: DRAFT,
      query: { format: "raw" },
    })
    .pipe(Effect.mapError(gone(id)), service.as(RawDraft));
  return Buffer.from(message.raw, "base64url").toString("latin1");
});

export const updateDraftLive = implement(updateDraft, (given) =>
  Effect.gen(function* update() {
    yield* takesAll(updateDraft, given);
    const { drop_formatting = false, id, ...asked } = given;
    yield* withoutHidden(asked);
    const before = yield* beforeOf(asked.account, id);
    const { html } = before;
    const isTextAlone = asked.body !== undefined && asked.html === undefined;
    const goes = isTextAlone && html !== null ? formattingIn(html) : [];
    if (goes.length > 0 && !drop_formatting) {
      return yield* new FormattingGoes({ goes, id });
    }
    // A draft with HTML keeps one, made of the new text.
    const input =
      isTextAlone && html !== null
        ? { ...asked, html: linesAsHtml(asked.body ?? "") }
        : asked;
    const old = yield* writtenOf(input.account, id);
    const open = openIn(old, before, input, goes.length > 0 ? html : null);
    if (open.length > 0) {
      return yield* new NotKept({ fields: open, id });
    }
    const { message, threadId } = yield* outgoingOf(input);
    yield* counted(input, message);
    const written = yield* rawOf(() => redrafted(old, html, input, message));
    const thread = { threadId: threadId ?? before.thread_id };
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
          raw: written,
        })
      )
      .pipe(Effect.mapError(gone(id)), service.as(Draft));
    yield* noted({ draft_id: draft.id, message_id: draft.message.id });
    return {
      before,
      id: draft.id,
      message_id: draft.message.id,
      thread_id: draft.message.threadId,
    };
  }).pipe(alone)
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
