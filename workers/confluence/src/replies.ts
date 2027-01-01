// The replies to the comments of a page. Confluence lists a page's comments without them (only the
// first of each thread, https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-comment/)
// and has the replies of one comment alone at a time, so each comment costs a request of its own.
import { Effect } from "effect";
import type { Schema } from "effect";

import { listOf } from "./content.ts";
import { service } from "./service.ts";
import { cursorOf } from "./site.ts";
import type { siteOf } from "./site.ts";

type Site = Effect.Success<ReturnType<typeof siteOf>>;
/** Which of a page's two kinds of comments: the name its addresses have. */
export type Kind = "footer-comments" | "inline-comments";

/** How many comments one call looks for replies to, at most. */
export const MOST_LOOKS = 100;
/** How many looks go to Confluence side by side. */
const AT_ONCE = 5;
const PAGE = 100;

/** A reply, and the comment or reply it answers. */
interface Reply<C> {
  readonly comment: C;
  readonly to: string;
}
/** What a thread holds beside its first comment. */
export interface Thread<C> {
  /** Every reply was read. */
  readonly complete: boolean;
  readonly replies: readonly Reply<C>[];
}

/**
 * The replies under each of these comments, and the replies to those, level by level until there are
 * none or the looks are used up. A thread that was not read to its end says so.
 */
export const threadsUnder = Effect.fnUntraced(function* threadsUnder<
  C extends { readonly id: string },
>(
  at: Site,
  kind: Kind,
  item: Schema.Codec<C, unknown>,
  roots: readonly string[]
) {
  const under = (id: string) =>
    at
      .send({
        method: "GET",
        params: { comment: id },
        path: `${at.v2}/${kind}/{comment}/children`,
        query: { "body-format": "storage", limit: PAGE },
      })
      .pipe(
        service.as(listOf(item)),
        Effect.map(({ _links, results }) => ({
          complete: cursorOf(_links?.next) === null,
          results,
        })),
        // Deleted since the page's comments were listed.
        Effect.catchIf(
          (failure) =>
            failure._tag === "ServiceRefused" && failure.status === 404,
          () => Effect.succeed({ complete: true, results: [] })
        )
      );
  const replies = new Map<string, Reply<C>[]>(roots.map((id) => [id, []]));
  const cut = new Set<string>();
  let level = roots.map((id) => ({ id, root: id }));
  let looks = MOST_LOOKS;
  while (level.length > 0) {
    const now = level.slice(0, looks);
    for (const { root } of level.slice(looks)) {
      cut.add(root);
    }
    looks -= now.length;
    const found = yield* Effect.forEach(
      now,
      ({ id, root }) =>
        under(id).pipe(Effect.map((of) => ({ ...of, id, root }))),
      { concurrency: AT_ONCE }
    );
    level = found.flatMap(({ complete, id, results, root }) => {
      if (!complete) {
        cut.add(root);
      }
      replies
        .get(root)
        ?.push(...results.map((comment) => ({ comment, to: id })));
      return results.map((comment) => ({ id: comment.id, root }));
    });
  }
  return (root: string): Thread<C> => ({
    complete: !cut.has(root),
    replies: replies.get(root) ?? [],
  });
});
