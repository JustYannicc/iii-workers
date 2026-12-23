import { given } from "connect/service";
// The handlers of comments and suggestions. Reading them is documents.get with comments included;
// changing them is one batchUpdate request each. The wide event gets counts, never what anyone
// wrote or who they are.
import { Effect, Option, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { edit, one, rangeOf, replied } from "./batch.ts";
import {
  acceptSuggestion,
  createSuggestion,
  describeSuggestion,
  createComment,
  deleteComment,
  deleteReply,
  deleteSuggestion,
  listComments,
  listSuggestions,
  rejectSuggestion,
  replyComment,
  updateComment,
} from "./comments.ts";
import { within } from "./parts.ts";
import { fetchDocument } from "./read.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { anchorsOf, commentOf, suggestionOf, Threads } from "./threads.ts";

interface Thread {
  readonly head: { readonly created_at: string | null } | null;
  readonly replies: readonly unknown[];
}

/** Where a thread sorts: when it was started, then its id. */
const keyOf = (thread: Thread, id: string) =>
  `${thread.head?.created_at ?? ""}|${id}`;

/** Code-unit order, the same for sorting and for the cursor, whatever the locale. */
const order = (a: string, b: string) => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

// Room in an answer for what wraps its threads: cut, next and revision_id.
const WRAPPER = 300;

const size = (value: unknown) => JSON.stringify(value).length;

/**
 * A thread made to fit `most` characters of JSON: its last replies left out first, then its quote
 * shortened. Linear in its replies: each one's size is measured once.
 */
const fitted = <A extends Thread & { readonly quote?: string | null }>(
  thread: A,
  most: number
): A => {
  let total = size({ ...thread, replies: [], replies_cut: true });
  const kept: unknown[] = [];
  for (const reply of thread.replies) {
    const more = size(reply) + 1;
    if (total + more > most) {
      break;
    }
    kept.push(reply);
    total += more;
  }
  const quote =
    typeof thread.quote === "string" && total > most
      ? thread.quote.slice(0, Math.max(0, thread.quote.length - (total - most)))
      : thread.quote;
  return {
    ...thread,
    ...(quote === undefined ? {} : { quote }),
    replies: kept,
    replies_cut: kept.length < thread.replies.length || quote !== thread.quote,
  };
};

/**
 * The threads after the cursor, oldest first, that fit `most` characters of JSON, at least one so
 * a long thread cannot stall the reading, and the cursor for the next page.
 */
const pageOf = <A extends Thread & { readonly quote?: string | null }>(
  all: readonly A[],
  idOf: (thread: A) => string,
  after: string | undefined,
  answerMost: number
) => {
  const most = answerMost - WRAPPER;
  const sorted = all.toSorted((a, b) =>
    order(keyOf(a, idOf(a)), keyOf(b, idOf(b)))
  );
  const rest =
    after === undefined
      ? sorted
      : sorted.filter(
          (thread) => order(keyOf(thread, idOf(thread)), after) > 0
        );
  const fits = within(rest, most);
  const [first] = rest;
  const kept =
    fits.kept.length === 0 && first !== undefined
      ? [fitted(first, most)]
      : fits.kept;
  const last = kept.at(-1);
  const more = rest.length > kept.length && last !== undefined;
  return { cut: more, kept, next: more ? keyOf(last, idOf(last)) : null };
};

const threadsOf = (input: {
  readonly account?: string | undefined;
  readonly document_id: string;
  readonly tab_id?: string | undefined;
}) =>
  Effect.gen(function* threads() {
    const { raw, read } = yield* fetchDocument({ ...input, comments: true });
    const found = yield* Effect.succeed(raw).pipe(service.as(Threads));
    return { found, revision_id: read.revision_id };
  });

export const listCommentsLive = implement(listComments, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const { getMaxChars } = yield* settings.get;
    const { found, revision_id } = yield* threadsOf(input);
    const anchors = anchorsOf(found.tabs ?? []);
    const all = (found.comments ?? [])
      .map((each) => commentOf(each, anchors))
      .filter(
        (each) =>
          (input.status === undefined || each.status === input.status) &&
          (input.tab_id === undefined ||
            each.ranges.length === 0 ||
            each.ranges.some((range) => range.tab_id === input.tab_id))
      );
    const part = pageOf(
      all,
      (thread) => thread.comment_id,
      input.after,
      getMaxChars
    );
    log.set({ document: { comments: all.length, cut: part.cut } });
    return {
      comments: part.kept,
      cut: part.cut,
      next: part.next,
      revision_id,
    };
  })
);

export const listSuggestionsLive = implement(listSuggestions, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const { getMaxChars } = yield* settings.get;
    const { found, revision_id } = yield* threadsOf(input);
    const all = (found.suggestions ?? [])
      .map(suggestionOf)
      .filter(
        (each) => input.status === undefined || each.status === input.status
      );
    const part = pageOf(
      all,
      (thread) => thread.suggestion_id,
      input.after,
      getMaxChars
    );
    log.set({ document: { cut: part.cut, suggestions: all.length } });
    return {
      cut: part.cut,
      next: part.next,
      revision_id,
      suggestions: part.kept,
    };
  })
);

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/response#InsertCommentResponse
const CommentReply = Schema.Struct({
  insertComment: Schema.Struct({
    commentThread: Schema.Struct({ commentId: Schema.String }),
  }),
});
const PostReply = Schema.Struct({
  addCommentReply: Schema.Struct({
    post: Schema.Struct({ postId: Schema.String }),
  }),
});

export const createCommentLive = implement(createComment, (input) =>
  Effect.gen(function* create() {
    const { edited, replies } = yield* edit(input, [
      {
        insertComment: {
          content: input.content,
          range: rangeOf(input),
          ...given({ assigneeEmailAddress: input.assignee_email }),
        },
      },
    ]);
    const reply = yield* replied(replies, CommentReply);
    return {
      ...edited,
      comment_id: reply.insertComment.commentThread.commentId,
    };
  })
);

const threadOf = (input: {
  readonly comment_id?: string | undefined;
  readonly suggestion_id?: string | undefined;
}) => given({ commentId: input.comment_id, suggestionId: input.suggestion_id });

export const replyCommentLive = implement(replyComment, (input) =>
  Effect.gen(function* reply() {
    const { edited, replies } = yield* edit(input, [
      {
        addCommentReply: {
          ...threadOf(input),
          post: given({
            assigneeEmail: input.assignee_email,
            commentAction: input.action,
            content: input.content,
          }),
        },
      },
    ]);
    const made = yield* replied(replies, PostReply);
    return { ...edited, post_id: made.addCommentReply.post.postId };
  })
);

export const updateCommentLive = implement(updateComment, (input) =>
  one(input, {
    updateCommentPost: {
      ...threadOf(input),
      content: input.content,
      postId: input.post_id,
    },
  })
);

export const deleteCommentLive = implement(deleteComment, (input) =>
  one(input, { deleteComment: { commentId: input.comment_id } })
);

export const deleteReplyLive = implement(deleteReply, (input) =>
  one(input, {
    deleteCommentReply: { ...threadOf(input), postId: input.post_id },
  })
);

export const createSuggestionLive = implement(createSuggestion, (input) =>
  Effect.gen(function* propose() {
    yield* requirePersonApproval(createSuggestion);
    const { edited } = yield* edit(
      { ...input, mode: "suggest" },
      input.requests
    );
    return edited;
  })
);

/** The most characters of one text the approval's line shows; the card beside it has the call. */
const EXCERPT = 40;
const Worded = Schema.Struct({
  containsText: Schema.optionalKey(
    Schema.Struct({ text: Schema.optionalKey(Schema.String) })
  ),
  replaceText: Schema.optionalKey(Schema.String),
  richLinkProperties: Schema.optionalKey(
    Schema.Struct({ uri: Schema.optionalKey(Schema.String) })
  ),
  text: Schema.optionalKey(Schema.String),
  uri: Schema.optionalKey(Schema.String),
});
const decodeWorded = Schema.decodeUnknownOption(Worded);

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** The start of a text in quotes, cut between characters and escaped, so it ends where it ends. */
const quoted = (words: string) => {
  // Longer than any excerpt, so a long text is not taken apart to its end.
  const parts = Array.from(
    characters.segment(words.slice(0, EXCERPT * 50)),
    ({ segment }) => segment
  );
  const start = parts.slice(0, EXCERPT).join("");
  return JSON.stringify(start.length < words.length ? `${start}…` : start);
};

/** A request as its kind, with what it looks for, writes or links to: insertText "Hello". */
const inWords = (request: Readonly<Record<string, Schema.Json>>) =>
  Object.entries(request)
    .map(([kind, asked]) => {
      const given_ = Option.getOrElse(
        decodeWorded(asked),
        (): typeof Worded.Type => ({})
      );
      const words = [
        given_.containsText?.text,
        given_.replaceText,
        given_.text,
        given_.uri,
        given_.richLinkProperties?.uri,
      ].flatMap((each) => (each === undefined ? [] : [quoted(each)]));
      return [kind, words.join(" → ")].filter((each) => each !== "").join(" ");
    })
    .join("+");

// What matters most comes first: the gate cuts a long line at its end.
export const describeSuggestionLive = implementDescription(
  describeSuggestion,
  ({ account, document_id, requests }: typeof createSuggestion.input.Type) =>
    `Suggest edits in the Google Doc ${document_id}, from ${account === undefined ? "the default account" : `account ${account}`} (Google may email its owner): ${requests.map(inWords).join(", ")}`
);

export const acceptSuggestionLive = implement(acceptSuggestion, (input) =>
  one(input, { acceptSuggestion: { suggestionId: input.suggestion_id } })
);

export const rejectSuggestionLive = implement(rejectSuggestion, (input) =>
  one(input, { rejectSuggestion: { suggestionId: input.suggestion_id } })
);

export const deleteSuggestionLive = implement(deleteSuggestion, (input) =>
  one(input, { deleteSuggestion: { suggestionId: input.suggestion_id } })
);

export const commentHandlers = [
  listCommentsLive,
  listSuggestionsLive,
  createCommentLive,
  replyCommentLive,
  updateCommentLive,
  deleteCommentLive,
  deleteReplyLive,
  createSuggestionLive,
  describeSuggestionLive,
  acceptSuggestionLive,
  rejectSuggestionLive,
  deleteSuggestionLive,
] as const;
