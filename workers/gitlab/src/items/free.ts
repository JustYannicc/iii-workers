// Which changes of an item would run without asking, asked of the conditions the changes themselves are
// held to: a page is offered no button that can only be refused.
import { Effect } from "effect";

import { isDraft } from "../follows.ts";
import { editsAlone } from "../own-edit.ts";
import { theirIssue, holdsIn } from "../own.ts";
import type { Condition, Own } from "../own.ts";
import type { MrDetail } from "./item-query.ts";

export interface Free {
  /** A comment, which needs no more than the project being theirs. */
  readonly comment: boolean;
  /** What touches neither its title nor whether it is open: approving, a thread, labels, its text. */
  readonly plain: boolean;
  readonly reopen: boolean;
  /** Another title, as one with or without Draft. */
  readonly title: boolean;
}
export const NOT_FREE: Free = {
  comment: false,
  plain: false,
  reopen: false,
  title: false,
};

const DRAFT = /^\s*(?:\[draft\]|\(draft\)|draft:)\s*/iu;
/** The title of one that is no draft: GitLab takes away one mark, and what is left may have another. */
const readyTitle = (title: string): string =>
  isDraft(title) ? readyTitle(title.replace(DRAFT, "")) : title;
/** The title that makes it a draft, or no longer one; undefined when nothing would be left of it. */
export const turnedTitle = (title: string) => {
  if (!isDraft(title)) {
    return `Draft: ${title}`;
  }
  const ready = readyTitle(title);
  return ready.trim() === "" ? undefined : ready;
};

/** Whether a change with these conditions would run without asking. What can't be found out now would not. */
export const holds = (own: Own, conditions: readonly Condition[]) =>
  holdsIn(own, conditions).pipe(Effect.orElseSucceed(() => false));

export const freeMr = (own: Own | undefined, iid: number, mr: MrDetail) => {
  if (own === undefined) {
    return Effect.succeed(NOT_FREE);
  }
  const { state, title } = mr;
  const which = { iid, project: own.id, title_now: title };
  const change = (input: Partial<Parameters<typeof editsAlone>[0]>) =>
    holds(own, editsAlone({ ...which, ...input }));
  const isClosed = state === "closed";
  return Effect.all(
    {
      comment: Effect.succeed(true),
      plain: change({ description: "" }),
      reopen: isClosed ? change({ state: "reopen" }) : Effect.succeed(false),
      title: change({
        title: isClosed ? title : (turnedTitle(title) ?? title),
      }),
    },
    { concurrency: 3 }
  );
};

/** Of an issue every change needs the same: that they opened it, since whoever did hears of each. */
export const isFreeIssue = (own: Own | undefined, iid: number) =>
  own === undefined ? Effect.succeed(false) : holds(own, [theirIssue(iid)]);
