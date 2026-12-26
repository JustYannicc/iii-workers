// What becomes of a rebase, which GitLab does in the background: how long this waits for it, and what
// the merge request says once it is over.
import { Effect } from "effect";

import { ServiceRefused } from "./contracts.ts";

/** A merge request while GitLab rebases it, and after. */
export interface Rebasing {
  readonly detailed_merge_status?: string | null | undefined;
  readonly merge_error?: string | null | undefined;
  readonly rebase_in_progress?: boolean | null | undefined;
  readonly sha?: string | null | undefined;
}

/** How often it is looked at, and how many seconds lie between: some ten in all, of a caller's 30. */
export const LOOKS = 6;
export const BETWEEN = 2;

const hasMoved = (now: Rebasing, before: Rebasing) =>
  (now.sha ?? before.sha) !== before.sha;
/**
 * An error that was not there before. The same words as before can be from an earlier merge or rebase, so
 * they say nothing of this one, neither that it failed nor that it did not.
 */
const hasFailed = (now: Rebasing, before: Rebasing) =>
  (now.merge_error ?? "") !== "" && now.merge_error !== before.merge_error;

/** What the looks after a rebase came to. */
export interface Looked<A> {
  /** The last one GitLab answered. */
  readonly last: A | undefined;
  /** The one by which it was over: another head than before, or a new error. */
  readonly over: A | undefined;
}

/**
 * Looks until this rebase is over. That GitLab no longer says it is at it is not enough, since the new head
 * can come a moment later.
 */
export const onceRebased = <A extends Rebasing, E, R>(
  look: Effect.Effect<A, E, R>,
  before: Rebasing
) =>
  Effect.gen(function* wait() {
    let last: A | undefined;
    let over: A | undefined;
    for (let at = 0; at < LOOKS && over === undefined; at += 1) {
      if (at > 0) {
        yield* Effect.sleep(`${BETWEEN} seconds`);
      }
      // GitLab took the rebase already: a look that fails says nothing of it, and is made again.
      const now = yield* Effect.option(look);
      if (now._tag === "Some") {
        last = now.value;
        const isAtIt = last.rebase_in_progress === true;
        over =
          !isAtIt && (hasFailed(last, before) || hasMoved(last, before))
            ? last
            : undefined;
      }
    }
    const looked: Looked<A> = { last, over };
    return looked;
  });

/** What a rebase answers. */
interface Rebased {
  readonly note?: string;
  readonly rebasing: boolean;
  readonly sha?: string;
  readonly unchanged: boolean;
}

const STILL =
  "GitLab took it and still rebases it, or does not say what became of it. Read the merge request again in a moment, and do not send this again meanwhile.";

const AGAIN =
  "GitLab is no longer rebasing it, and still shows the same failure as before, so it has most likely failed again. Its new head can still come: read the merge request again in a moment, and do not send this again before.";

/** Its head and its error are as they were, and GitLab says that it is not at it. */
const looksFailedAgain = (last: Rebasing | undefined, before: Rebasing) =>
  last?.rebase_in_progress === false &&
  (last.merge_error ?? "") !== "" &&
  last.merge_error === before.merge_error;

/** What to answer of a rebase, or why GitLab did not make it. GitLab's own words stay out. */
export const outcomeOf = (
  before: Rebasing,
  { last, over }: Looked<Rebasing>
): Effect.Effect<Rebased, ServiceRefused> => {
  if (over === undefined) {
    return Effect.succeed({
      note: looksFailedAgain(last, before) ? AGAIN : STILL,
      rebasing: true,
      unchanged: false,
    });
  }
  const { detailed_merge_status } = over;
  const sha = over.sha ?? "";
  // Asked first: somebody can push while GitLab fails to rebase, and that head is not the rebase's.
  if (hasFailed(over, before)) {
    const conflicts =
      detailed_merge_status === "conflict"
        ? "it conflicts with its target branch"
        : "most likely it conflicts with its target branch";
    return Effect.fail(
      new ServiceRefused({
        reason: hasMoved(over, before)
          ? `GitLab could not rebase it: ${conflicts}. Somebody pushed meanwhile, so its head is now ${sha}: read what came since.`
          : `GitLab could not rebase it, and its branch is as it was: ${conflicts}. Rebase it with git, or merge the target branch into it.`,
        service: "GitLab",
        status: 409,
      })
    );
  }
  return Effect.succeed({ rebasing: false, sha, unchanged: false });
};
