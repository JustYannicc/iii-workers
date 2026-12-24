// What a call that reaches others goes through once the person approved it: the document, the thread
// and the words it names are read again, and nothing is changed when Google has them otherwise. The
// change then goes out at the revision that was read, where Google gives one (to those who may edit).
import { Effect } from "effect";
import { heldTo, NotWhatWasApproved } from "google-suite/asking";
import { begins } from "google-suite/words";

import { bodyOf, Elements, segmentOf } from "./document.ts";
import { linesOf } from "./parts.ts";
import { fetchDocument } from "./read.ts";
import { service } from "./service.ts";
import { commentOf, suggestionOf, Threads } from "./threads.ts";

interface Named {
  readonly account?: string | undefined;
  readonly document_id: string;
  readonly document_title: string;
}

/** Where a change goes: the document, at the revision read. */
const targetOf = (input: Named, revision: string | null) => ({
  account: input.account,
  document_id: input.document_id,
  required_revision_id: revision ?? undefined,
});

/** The document, once it is called what the person read. */
export const theDocumentNow = Effect.fnUntraced(function* theDocumentNow(
  input: Named & { readonly tab_id?: string | undefined }
) {
  const { content, read, tab } = yield* fetchDocument(input);
  yield* heldTo("the document's title", read.title === input.document_title);
  return { content, tab, target: targetOf(input, read.revision_id) };
});

/** The text between two indexes, as far as it is shown to the person. */
export const isOnText = Effect.fnUntraced(function* isOnText(
  input: Named & {
    readonly end_index: number;
    readonly on_text: string;
    readonly segment_id?: string | undefined;
    readonly start_index: number;
    readonly tab_id?: string | undefined;
  }
) {
  const { tab, target } = yield* theDocumentNow(input);
  const elements = yield* Effect.succeed(
    input.segment_id === undefined
      ? bodyOf(tab)
      : (segmentOf(tab, input.segment_id) ?? [])
  ).pipe(service.as(Elements));
  const text = linesOf(elements)
    .map((line) =>
      line.text.slice(
        Math.max(0, input.start_index - line.start_index),
        Math.max(0, input.end_index - line.start_index)
      )
    )
    .join("");
  yield* heldTo(
    "the text to comment on",
    text.length > 0 && begins(text, input.on_text)
  );
  return target;
});

/** The thread a call names, with what tells the person which one it is. */
export const theThreadNow = Effect.fnUntraced(function* theThreadNow(
  input: Named & {
    readonly comment_id?: string | undefined;
    readonly suggestion_id?: string | undefined;
  }
) {
  const { raw, read } = yield* fetchDocument({
    account: input.account,
    comments: true,
    document_id: input.document_id,
  });
  yield* heldTo("the document's title", read.title === input.document_title);
  const { comments = [], suggestions = [] } = yield* Effect.succeed(raw).pipe(
    service.as(Threads)
  );
  const comment = comments
    .map((each) => commentOf(each, {}))
    .find((each) => each.comment_id === input.comment_id);
  const suggestion = suggestions
    .map(suggestionOf)
    .find((each) => each.suggestion_id === input.suggestion_id);
  const found = comment ?? suggestion;
  if (found === undefined) {
    return yield* new NotWhatWasApproved({ what: "the thread" });
  }
  const replies = found.replies.filter((each) => !each.deleted);
  return {
    author: found.head?.author ?? null,
    posts: [...(found.head === null ? [] : [found.head]), ...replies],
    reply_authors: replies.map((each) => each.author),
    target: targetOf(input, read.revision_id),
    text: comment?.head?.content ?? suggestion?.summary ?? "",
  };
});

type ThreadNow = Effect.Success<ReturnType<typeof theThreadNow>>;

/** The thread was begun with the words, and by whom, the person read. */
export const isBegunBy = (now: ThreadNow, text: string, by: string | null) =>
  Effect.andThen(
    heldTo("what the thread is about", begins(now.text, text)),
    heldTo("who began the thread", now.author === by)
  );

/** The comment is assigned to whom the person read, when the call hands it to somebody else. */
export const isAssignedTo = (now: ThreadNow, email: string | undefined) =>
  email === undefined
    ? Effect.void
    : heldTo(
        "whom the comment is assigned to",
        now.posts.findLast(({ assignee_email }) => assignee_email !== null)
          ?.assignee_email === email
      );

/** All that goes with the thread is what the person read. */
export const isAllThatGoes = (
  now: ThreadNow,
  text: string,
  authors: readonly (string | null)[]
) =>
  Effect.andThen(
    heldTo("what the thread is about", begins(now.text, text)),
    heldTo(
      "who replied to it",
      JSON.stringify(now.reply_authors) === JSON.stringify(authors)
    )
  );

/** The post says what the person read. */
export const isPost = (now: ThreadNow, id: string, says: string) =>
  heldTo(
    "what the comment says now",
    now.posts.some((post) => post.post_id === id && begins(post.content, says))
  );
