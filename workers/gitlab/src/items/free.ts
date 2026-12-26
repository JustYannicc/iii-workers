// Which changes of an item would run without asking, asked of the conditions the changes themselves are
// held to: a page is offered no button that can only be refused.
import { Effect } from "effect";

import { isDraft } from "../follows.ts";
import { editsAlone } from "../own-edit.ts";
import { rebasesAlone, STOPS_ALONE } from "../own-work.ts";
import { holdsIn, namesNobody, theirIssue } from "../own.ts";
import type { Condition, Own } from "../own.ts";
import type { MrDetail } from "./item-query.ts";

/** What of its text would, as it is now: a text that names somebody is refused also with a word added. */
interface FreeText {
  readonly text: boolean;
  readonly title: boolean;
}
export interface FreeIssue extends FreeText {
  /** A comment, or one of theirs changed. */
  readonly comment: boolean;
  /** What touches neither its title nor whether it is open: approving, a thread, labels, people. */
  readonly plain: boolean;
}
export interface Free extends FreeIssue {
  /** Made a draft, or no longer one. */
  readonly draft: boolean;
  readonly rebase: boolean;
  readonly reopen: boolean;
  /** Taken back from merging by itself. */
  readonly stop: boolean;
}
export const NOT_FREE: Free = {
  comment: false,
  draft: false,
  plain: false,
  rebase: false,
  reopen: false,
  stop: false,
  text: false,
  title: false,
};

const never = Effect.succeed(false);
/** Whether a change with these conditions would run without asking. What can't be found out now would not. */
export const holds = (own: Own, conditions: readonly Condition[]) =>
  holdsIn(own, conditions).pipe(Effect.orElseSucceed(() => false));
const isQuiet = (own: Own, text: string | null | undefined) =>
  holds(own, [namesNobody([text ?? undefined])]);

export const freeMr = (own: Own | undefined, iid: number, mr: MrDetail) =>
  Effect.gen(function* lookAhead() {
    if (own === undefined) {
      return NOT_FREE;
    }
    const { description, state, title } = mr;
    const which = { iid, project: own.id, title_now: title };
    const change = (input: Partial<Parameters<typeof editsAlone>[0]>) =>
      holds(own, editsAlone({ ...which, ...input }));
    const { draft, plain, ...rest } = yield* Effect.all(
      {
        // Another title needs the same, whatever it says.
        draft: change({ draft: !isDraft(title) }),
        plain: change({}),
        rebase:
          mr.divergedFromTargetBranch === true
            ? holds(own, rebasesAlone(iid))
            : never,
        reopen: state === "closed" ? change({ state: "reopen" }) : never,
        stop: mr.autoMergeEnabled === true ? holds(own, STOPS_ALONE) : never,
      },
      { concurrency: 3 }
    );
    return {
      ...rest,
      comment: true,
      draft,
      plain,
      text: plain && (yield* isQuiet(own, description)),
      title: draft && (yield* isQuiet(own, title)),
    } satisfies Free;
  });

/** Of an issue every change needs the same: that they opened it, since whoever did hears of each. */
export const freeIssue = (
  own: Own | undefined,
  iid: number,
  { description, title }: Pick<MrDetail, "description" | "title">
) =>
  Effect.gen(function* lookAhead() {
    if (own === undefined || !(yield* holds(own, [theirIssue(iid)]))) {
      return NOT_FREE satisfies FreeIssue;
    }
    return {
      comment: true,
      plain: true,
      text: yield* isQuiet(own, description),
      title: yield* isQuiet(own, title),
    } satisfies FreeIssue;
  });
