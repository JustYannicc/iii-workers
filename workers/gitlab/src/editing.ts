// An edit of a merge request or an issue sent, once what it names was read: single people as the whole
// lists GitLab wants, the description only over the one that was read, and nothing when it is so already.
import { ServiceRefused } from "connect/service";
import { Effect } from "effect";
import { isNumber } from "effect/Predicate";

import { isAsItWas } from "./as-it-was.ts";
import type { Edit, Thing } from "./as-it-was.ts";
import { NotDone } from "./contracts.ts";
import type { People } from "./contracts/people.ts";
import { changedMeanwhile, isSameText, saysStill } from "./ending.ts";
import { listsFor, saysWho } from "./people.ts";
import { givenKeys } from "./requests.ts";
import { note } from "./service.ts";

interface Asked extends People {
  readonly account?: string | undefined;
  readonly description?: string | undefined;
  readonly was?: string | undefined;
}

const CONFLICT = 409;

/**
 * GitLab from 19.7 on refuses a new text when the version it was sent with is over: somebody wrote there
 * between the last look and the write. https://docs.gitlab.com/api/merge_requests/#update-a-merge-request
 */
const overtaken = ({ add_labels, remove_labels, state_event }: Edit) =>
  // What GitLab changes before it looks at the version, in the same request.
  (add_labels ?? remove_labels ?? state_event) === undefined
    ? changedMeanwhile("its title or description")
    : new NotDone({
        code: "half_done",
        reason:
          "somebody else changed the title or description at the same time, so those are not changed. GitLab may have changed the labels or the state all the same: read it again.",
      });

/**
 * Sends `body` with `write`. `look` reads the thing as it is now, and still called what the person read;
 * `lock_version` is GitLab's count of its texts as `before` had it.
 */
export const edit = <T extends Thing, E, R, E2, R2>(
  asked: Asked,
  body: Edit,
  {
    before,
    lock_version,
    look,
    milestone,
    write,
  }: {
    readonly before: T;
    readonly lock_version: number | null | undefined;
    readonly look: Effect.Effect<Thing, E, R>;
    /** The milestone it is in. */
    readonly milestone: Thing["milestone"];
    readonly write: (body: Edit) => Effect.Effect<T, E2, R2>;
  }
) =>
  Effect.gen(function* send() {
    const { account, description, was } = asked;
    if (!isSameText(before.description, description)) {
      yield* saysStill("the description", before.description, was);
    }
    const { ids, now } = yield* listsFor(account, asked, look);
    const all = { ...body, ...ids };
    // Which fields changed, never what they were changed to.
    yield* note({ changed: givenKeys({ ...all }) });
    if (isAsItWas({ ...before, milestone, ...now }, all)) {
      return { ...before, before, unchanged: true };
    }
    const isHeld = was !== undefined && isNumber(lock_version);
    const after = yield* write(isHeld ? { ...all, lock_version } : all).pipe(
      // GitLab says 409 of other things too, such as another merge request of the same two branches: so
      // what it has now says which it was.
      Effect.tapError((failure) =>
        isHeld &&
        failure instanceof ServiceRefused &&
        failure.status === CONFLICT
          ? Effect.option(look).pipe(
              Effect.flatMap((there) =>
                there._tag === "Some" &&
                (there.value.lock_version !== lock_version ||
                  there.value.title !== before.title ||
                  !isSameText(there.value.description, before.description))
                  ? Effect.fail(overtaken(all))
                  : Effect.void
              )
            )
          : Effect.void
      )
    );
    return {
      ...after,
      before,
      unchanged: false,
      ...(yield* saysWho(ids, look)),
    };
  });
