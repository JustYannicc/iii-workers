// Footer comments and inline comments, read and written as text. An inline comment is put on a
// passage by its words: Confluence wants how often they occur on the page and which occurrence
// is meant, which this counts in the page's text as Confluence matches it (storage.ts's matchText). What comments say never goes on the wide event.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { contentPath, listOf, readContent, Storage } from "./content.ts";
import {
  createComment,
  createInlineComment,
  InputRefused,
  listComments,
  listInlineComments,
  resolveInlineComment,
} from "./contracts.ts";
import {
  createCommentAsked,
  createInlineCommentAsked,
  resolveInlineCommentAsked,
} from "./contracts/asked.ts";
import { formattingOf } from "./formatting.ts";
import { threadsUnder } from "./replies.ts";
import type { Thread } from "./replies.ts";
import { service } from "./service.ts";
import { below, cursorOf, pageOf, siteOf } from "./site.ts";
import type { Where } from "./site.ts";
import { matchText, storageToText, textToStorage } from "./storage.ts";

const Version = Schema.optionalKey(
  Schema.Struct({
    authorId: Schema.optionalKey(Schema.String),
    createdAt: Schema.optionalKey(Schema.String),
    number: Schema.optionalKey(Schema.Int),
  })
);
const RawComment = Schema.Struct({
  body: Storage,
  id: Schema.String,
  version: Version,
});
const RawInline = Schema.Struct({
  body: Storage,
  id: Schema.String,
  properties: Schema.optionalKey(
    Schema.Struct({
      inlineOriginalSelection: Schema.optionalKey(Schema.String),
    })
  ),
  resolutionStatus: Schema.optionalKey(
    Schema.Literals(["open", "reopened", "resolved", "dangling"])
  ),
  version: Version,
});

/** What a comment has beside paragraphs; null when Confluence leaves the text out. */
const formattingIn = (storage: string | undefined) =>
  storage === undefined ? null : (formattingOf(storage) ?? null);

const commentOf = (comment: typeof RawComment.Type) => ({
  author_id: comment.version?.authorId ?? null,
  created: comment.version?.createdAt ?? null,
  formatting: formattingIn(comment.body?.storage?.value),
  id: comment.id,
  text: storageToText(comment.body?.storage?.value ?? ""),
});

/** A thread as its first comment says it: every reply, oldest first. */
const threadOf = ({ complete, replies }: Thread<typeof RawComment.Type>) => ({
  replies: replies
    .map(({ comment, to }) => ({ ...commentOf(comment), in_reply_to: to }))
    .toSorted((one, other) =>
      (one.created ?? "").localeCompare(other.created ?? "")
    ),
  replies_complete: complete,
});

const inlineOf = (comment: typeof RawInline.Type) => ({
  ...commentOf(comment),
  resolution: comment.resolutionStatus ?? null,
  selection: comment.properties?.inlineOriginalSelection ?? null,
  version: comment.version?.number ?? null,
});

export const listCommentsLive = implement(listComments, (input) =>
  Effect.gen(function* listCommentsHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { page: input.id });
    const found = yield* at
      .send({
        method: "GET",
        ...below(contentPath(at, "pages", input.id), "/footer-comments"),
        query: {
          "body-format": "storage",
          cursor: input.cursor,
          limit: yield* pageOf(input.limit),
        },
      })
      .pipe(service.as(listOf(RawComment)));
    const under = yield* threadsUnder(
      at,
      "footer-comments",
      RawComment,
      found.results.map(({ id }) => id)
    );
    log.set({ confluence: { comments: found.results.length } });
    return {
      comments: found.results.map((comment) => ({
        ...commentOf(comment),
        ...threadOf(under(comment.id)),
      })),
      next_cursor: cursorOf(found._links?.next),
    };
  })
);

export const createCommentLive = implement(createComment, (input) =>
  Effect.gen(function* createCommentHandler() {
    yield* requirePersonApproval(createComment);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { page: input.id });
    yield* createCommentAsked.heldTo(input, at);
    const created = yield* at
      .send({
        body: {
          body: { representation: "storage", value: textToStorage(input.text) },
          pageId: input.id,
        },
        method: "POST",
        path: `${at.v2}/footer-comments`,
      })
      .pipe(service.as(RawComment));
    log.set({ confluence: { comment: created.id } });
    return commentOf(created);
  })
);

export const listInlineCommentsLive = implement(listInlineComments, (input) =>
  Effect.gen(function* listInlineCommentsHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { page: input.id });
    const found = yield* at
      .send({
        method: "GET",
        ...below(contentPath(at, "pages", input.id), "/inline-comments"),
        query: {
          "body-format": "storage",
          cursor: input.cursor,
          limit: yield* pageOf(input.limit),
          "resolution-status": input.resolution?.join(","),
        },
      })
      .pipe(service.as(listOf(RawInline)));
    const under = yield* threadsUnder(
      at,
      "inline-comments",
      RawComment,
      found.results.map(({ id }) => id)
    );
    log.set({ confluence: { comments: found.results.length } });
    return {
      comments: found.results.map((comment) => ({
        ...inlineOf(comment),
        ...threadOf(under(comment.id)),
      })),
      next_cursor: cursorOf(found._links?.next),
    };
  })
);

/** How often `words` occur in `text`, one after another without overlapping. */
const occurrences = (text: string, words: string) => {
  let count = 0;
  for (
    let at = text.indexOf(words);
    at !== -1;
    at = text.indexOf(words, at + words.length)
  ) {
    count += 1;
  }
  return count;
};

export const createInlineCommentLive = implement(createInlineComment, (input) =>
  Effect.gen(function* createInlineCommentHandler() {
    yield* requirePersonApproval(createInlineComment);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { page: input.id });
    yield* createInlineCommentAsked.heldTo(input, at);
    const page = yield* readContent(at, "pages", input.id);
    const count = occurrences(
      matchText(page.body?.storage?.value ?? ""),
      input.selection
    );
    const occurrence = input.occurrence ?? 1;
    log.set({ confluence: { occurrence, occurrences: count } });
    if (count < occurrence) {
      return yield* new InputRefused({
        reason:
          count === 0
            ? "Those words are not on the page as it reads now; copy them from confluence::pages::get's text."
            : `Those words occur ${count} times on the page; occurrence ${occurrence} is not one of them.`,
      });
    }
    const created = yield* at
      .send({
        body: {
          body: { representation: "storage", value: textToStorage(input.text) },
          inlineCommentProperties: {
            textSelection: input.selection,
            textSelectionMatchCount: count,
            textSelectionMatchIndex: occurrence - 1,
          },
          pageId: input.id,
        },
        method: "POST",
        path: `${at.v2}/inline-comments`,
      })
      .pipe(service.as(RawInline));
    log.set({ confluence: { comment: created.id } });
    return inlineOf(created);
  })
);

export const resolveInlineCommentLive = implement(
  resolveInlineComment,
  (input) =>
    Effect.gen(function* resolveInlineCommentHandler() {
      yield* requirePersonApproval(resolveInlineComment);
      const at = yield* siteOf(input, { comment: input.comment_id });
      yield* resolveInlineCommentAsked.heldTo(input, at);
      const inline: Where = {
        params: { comment_id: input.comment_id },
        path: `${at.v2}/inline-comments/{comment_id}`,
      };
      const current = yield* at
        .send({ method: "GET", ...inline, query: { "body-format": "storage" } })
        .pipe(service.as(RawInline));
      const text = current.body?.storage?.value;
      const number = current.version?.number;
      if (text === undefined || number === undefined) {
        return yield* new InputRefused({
          reason:
            "Confluence did not say what the comment says now or which version that is, so nothing was changed.",
        });
      }
      // Confluence takes a resolution as the comment's next version, with its body as it is.
      const changed = yield* at
        .send({
          body: {
            body: {
              representation: "storage",
              value: text,
            },
            resolved: input.resolved,
            version: { number: number + 1 },
          },
          method: "PUT",
          ...inline,
        })
        .pipe(service.as(RawInline));
      return inlineOf(changed);
    })
);
