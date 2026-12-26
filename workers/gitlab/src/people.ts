// Single people put on a merge request or an issue, or taken off. GitLab takes whole lists only, and the
// last one wins: so the list is read right before it is written, and once more after. What somebody does in
// the moment between that read and the write nobody can see from here.
import { given, UnexpectedAnswer } from "connect/service";
import { Effect } from "effect";

import { isList } from "./as-it-was.ts";
import type { Edit } from "./as-it-was.ts";
import type { User } from "./contracts.ts";
import type { People } from "./contracts/people.ts";
import { idsOf } from "./held.ts";
import { people } from "./said.ts";

/** Who is on it, as GitLab has it; `reviewers` is missing for an issue, and where GitLab leaves it out. */
interface Thing {
  readonly assignees: readonly User[];
  readonly reviewers?: readonly User[] | undefined;
}

/** The list with these added and these taken off, each once. */
const listWith = (
  now: readonly User[],
  added: readonly number[] = [],
  removed: readonly string[] = []
) => {
  const off = new Set(removed.map((name) => name.toLowerCase()));
  const stay = now.flatMap(({ id, username }) =>
    off.has(username.toLowerCase()) ? [] : [id]
  );
  return [...new Set([...stay, ...added])];
};

/**
 * The whole lists a change of single people comes to, and who is on it now, as `look` reads it right
 * before; nothing for a change that names nobody so.
 */
export const listsFor = Effect.fnUntraced(function* listsFor<E, R>(
  account: string | undefined,
  call: People,
  look: Effect.Effect<Thing, E, R>
) {
  const { add_assignees, add_reviewers } = call;
  const { remove_assignees, remove_reviewers } = call;
  const isAssigned = (add_assignees ?? remove_assignees) !== undefined;
  const isReviewed = (add_reviewers ?? remove_reviewers) !== undefined;
  if (!isAssigned && !isReviewed) {
    return { ids: {}, now: {} };
  }
  const assigned = yield* idsOf(account, add_assignees);
  const asked = yield* idsOf(account, add_reviewers);
  const { assignees, reviewers } = yield* look;
  if (isReviewed && reviewers === undefined) {
    return yield* new UnexpectedAnswer({
      reason:
        "GitLab does not say who its reviewers are, so nobody was added or taken off",
      service: "GitLab",
    });
  }
  return {
    ids: given({
      assignee_ids: isAssigned
        ? listWith(assignees, assigned, remove_assignees)
        : undefined,
      reviewer_ids: isReviewed
        ? listWith(reviewers ?? [], asked, remove_reviewers)
        : undefined,
    }),
    now: { assignees, reviewers },
  };
});

const onIt = (users: readonly User[] | undefined) =>
  people((users ?? []).map(({ username }) => username));

/** What to say when the lists are not what was written, from what `look` reads after; nothing when they are. */
export const saysWho = Effect.fnUntraced(function* saysWho<E, R>(
  { assignee_ids, reviewer_ids }: Edit,
  look: Effect.Effect<Thing, E, R>
) {
  if (assignee_ids === undefined && reviewer_ids === undefined) {
    return {};
  }
  const now = yield* Effect.option(look);
  if (now._tag === "None") {
    return {
      note: "It is changed, but who is on it now could not be read again. Look whether somebody else changed it at the same time.",
    };
  }
  const { assignees, reviewers } = now.value;
  const other = [
    assignee_ids === undefined || isList(assignees, assignee_ids)
      ? []
      : [`assigned to ${onIt(assignees)}`],
    reviewer_ids === undefined || isList(reviewers, reviewer_ids)
      ? []
      : [`reviewed by ${onIt(reviewers)}`],
  ].flat();
  return other.length === 0
    ? {}
    : {
        note: `It is now ${other.join(" and ")}, which is not what was asked for: somebody else changed it at the same time, or this GitLab keeps only the first of several people, as its free plan does.`,
      };
});
