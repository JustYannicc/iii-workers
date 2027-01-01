// Read the threads with suggestions inline. Log counts alone.
import { UnexpectedAnswer } from "connect/service";
import { Effect } from "effect";
import { bytesOf, fitting, MOST_BYTES } from "google-suite/answer-size";
import { EvlogLogger, implement } from "iii-effect";

import { listComments, listSuggestions } from "./comments.ts";
import { fetchDocument } from "./fetch.ts";
import { bounded, within } from "./parts.ts";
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

/**
 * A thread made to fit `most` characters of JSON: its last replies left out first, then its quote
 * shortened. Linear in its replies: each one's size is measured once.
 */
const fitted = <A extends Thread & { readonly quote?: string | null }>(
  thread: A,
  most: number
): A => {
  let total = bytesOf(
    JSON.stringify({ ...thread, replies: [], replies_cut: true })
  );
  const kept: unknown[] = [];
  for (const reply of thread.replies) {
    const more = bytesOf(JSON.stringify(reply)) + 1;
    if (total + more > most) {
      break;
    }
    kept.push(reply);
    total += more;
  }
  const quote =
    typeof thread.quote === "string" && total > most
      ? thread.quote.slice(
          0,
          fitting(
            thread.quote,
            thread.quote.length,
            most - (total - bytesOf(JSON.stringify(thread.quote)))
          )
        )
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

const threadsOf = (
  kind: "comments" | "suggestions",
  input: {
    readonly account?: string | undefined;
    readonly document_id: string;
    readonly tab_id?: string | undefined;
  }
) =>
  Effect.gen(function* threads() {
    const { raw, read, source } = yield* fetchDocument({
      ...input,
      comments: true,
    });
    const found = yield* Effect.succeed(raw).pipe(service.as(Threads));
    // A missing list could mean the tool left it out, even though we asked for it.
    if (source === "tools" && found[kind] === undefined) {
      return yield* new UnexpectedAnswer({
        reason: `Google left out the requested list of ${kind}.`,
        service: service.service.name,
      });
    }
    return { found, revision_id: read.revision_id, title: read.title };
  });

export const listCommentsLive = implement(listComments, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const { getMaxChars } = yield* settings.get;
    const { found, revision_id, title } = yield* threadsOf("comments", input);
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
      Math.min(
        getMaxChars,
        MOST_BYTES - bytesOf(JSON.stringify({ title, revision_id }))
      )
    );
    log.set({ document: { comments: all.length, cut: part.cut } });
    return yield* bounded({
      comments: part.kept,
      cut: part.cut,
      next: part.next,
      revision_id,
      title,
    });
  })
);

export const listSuggestionsLive = implement(listSuggestions, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const { getMaxChars } = yield* settings.get;
    const { found, revision_id, title } = yield* threadsOf(
      "suggestions",
      input
    );
    const all = (found.suggestions ?? [])
      .map(suggestionOf)
      .filter(
        (each) => input.status === undefined || each.status === input.status
      );
    const part = pageOf(
      all,
      (thread) => thread.suggestion_id,
      input.after,
      Math.min(
        getMaxChars,
        MOST_BYTES - bytesOf(JSON.stringify({ title, revision_id }))
      )
    );
    log.set({ document: { cut: part.cut, suggestions: all.length } });
    return yield* bounded({
      cut: part.cut,
      next: part.next,
      revision_id,
      suggestions: part.kept,
      title,
    });
  })
);

export const commentHandlers = [listCommentsLive, listSuggestionsLive] as const;
