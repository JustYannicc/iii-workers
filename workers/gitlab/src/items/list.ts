// Merge requests or issues over every GitLab at once. The accounts are asked side by side, and one that
// fails or hangs is a line in `problems` while the others' rows are there.
import { given } from "connect/service";
import { Clock, Effect } from "effect";
import { implement } from "iii-effect";

import { ItemsFailed } from "../contracts/items-format.ts";
import type { Late, Problem } from "../contracts/items-format.ts";
import { listItems } from "../contracts/items.ts";
import type { ListInput } from "../contracts/items.ts";
import { note } from "../service.ts";
import { accounts } from "./accounts.ts";
import type { Account } from "./accounts.ts";
import { placeOf } from "./cursor.ts";
import type { Place } from "./cursor.ts";
import { holdOf } from "./desk.ts";
import { stamp } from "./kept.ts";
import { askAll } from "./list-ask.ts";
import type { Step } from "./list-ask.ts";
import { othersIn, unsupportedIn } from "./list-asked.ts";
import { merged, nextOf } from "./pages.ts";
import { ANSWERS_WITHIN, invalid, problemOf } from "./problems.ts";

/** When a page asks again. */
const REFRESH = 120_000;

/** Which sources are asked; the failure for one that is not there. */
const chosenFrom = (
  all: readonly Account[],
  ids: readonly string[] | undefined
) => {
  const other = ids?.find((id) => !all.some(({ source }) => source === id));
  return other === undefined
    ? Effect.succeed(
        ids === undefined
          ? all
          : all.filter(({ source }) => ids.includes(source))
      )
    : Effect.fail(
        invalid(
          `There is no source ${other}: gitlab::items::sources names them.`
        )
      );
};

/** When it makes sense to ask again: not before a limit is over. */
export const refreshAfter = (
  sources: readonly Account[],
  usual: number,
  isList: boolean
) =>
  Effect.gen(function* findWait() {
    const now = yield* Clock.currentTimeMillis;
    const holds = yield* Effect.all(
      sources.map(({ source }) => holdOf(source, isList))
    );
    // With several, the ones that answer are not kept waiting for the one that does not.
    const waits = holds.map((hold) =>
      hold === undefined ? usual : Math.max(usual, hold.until - now)
    );
    return Math.ceil(waits.length === 0 ? usual : Math.min(...waits));
  });

const FULL_SECOND: Problem = {
  code: "unsupported",
  message:
    "More than a hundred of these have the time of the same second, and GitLab gives no way past them. A filter or a word brings what comes after.",
};
const UNSHOWN: Problem = {
  code: "unavailable",
  message:
    "Too many in a row could not be read as GitLab gave them. A filter or a word brings what comes after.",
};
/** Parts without a row that can be shown, before the next one is given as it is. */
const EMPTY_PARTS = 4;

/** A page of the list. A part of which no row can be shown is passed over: a page without rows is the end. */
const readPage = (
  all: readonly Account[],
  chosen: readonly Account[],
  input: ListInput,
  from: Place | undefined
) =>
  Effect.gen(function* readParts() {
    // One limit for all of the answer, however many parts it takes.
    const ends = (yield* Clock.currentTimeMillis) + ANSWERS_WITHIN;
    const problems: Problem[] = [];
    let step: Step = { isFull: false, place: from };
    for (let turn = 1; ; turn += 1) {
      const heard = yield* askAll(all, chosen, input, step, ends);
      const answers = heard.flatMap((each) => each.answers);
      problems.push(...heard.flatMap((each) => each.problems));
      const page = merged(
        input,
        step.place,
        answers.flatMap(({ value }) => value.streams)
      );
      const isStuck = page.more && page.items.length === 0;
      const isOver = page.place === undefined && step.isFull;
      if (!isStuck || isOver || turn === EMPTY_PARTS) {
        return {
          answers,
          page,
          problems: isStuck
            ? [...problems, isOver ? FULL_SECOND : UNSHOWN]
            : problems,
        };
      }
      // On from where it got to, or with all GitLab gives where every row was seen already.
      step =
        page.place === undefined
          ? { isFull: true, place: step.place }
          : { isFull: false, place: page.place };
    }
  });

/** Each line once: two parts of a page can say the same. */
const once = (problems: readonly Problem[]) => [
  ...new Map(problems.map((one) => [JSON.stringify(one), one])).values(),
];

export const listItemsLive = implement(listItems, (input) =>
  Effect.gen(function* list() {
    const unsupported = unsupportedIn(input);
    const now = stamp(yield* Clock.currentTimeMillis);
    const nothing = {
      items: [],
      problems: [],
      read_at: now,
      refresh_after_ms: REFRESH,
      unsupported,
    };
    if (unsupported.length > 0) {
      return nothing;
    }
    const place = placeOf(input);
    if (place instanceof ItemsFailed) {
      return yield* place;
    }
    const known = yield* Effect.result(accounts);
    if (known._tag === "Failure") {
      return { ...nothing, problems: [problemOf(known.failure)] };
    }
    const chosen = yield* chosenFrom(known.success, input.sources);
    const works = chosen.filter(({ failure }) => failure === undefined);
    // An account none of whose own lists can have such items has nothing to be asked.
    const others = works.map(({ me }) => othersIn(input, me));
    const asked = works.filter((_, index) => others[index]?.length === 0);
    if (works.length > 0 && asked.length === 0) {
      return { ...nothing, unsupported: [...new Set(others.flat())] };
    }
    const { answers, page, problems } = yield* readPage(
      known.success,
      asked,
      input,
      place
    );
    const said = once([
      ...chosen.flatMap(({ failure }) => (failure ? [problemOf(failure)] : [])),
      ...problems,
    ]);
    const late: Late | undefined = answers.find((each) => each.late)?.late;
    yield* note({
      found: page.items.length,
      late: late !== undefined,
      problems: said.length,
      sources: chosen.length,
    });
    return {
      ...given({
        late,
        // Nothing came of this page: it is the same place again.
        next: answers.length === 0 ? input.cursor : nextOf(input, page),
      }),
      items: page.items,
      problems: said,
      read_at:
        answers.length === 0
          ? now
          : stamp(Math.min(...answers.map(({ at }) => at))),
      refresh_after_ms: yield* refreshAfter(chosen, REFRESH, true),
      unsupported,
    };
  })
);
