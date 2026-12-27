import { given } from "connect/service";
import { Clock, Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import {
  ACCOUNTS,
  ANSWERS_WITHIN,
  invalid,
  merged,
  nextOf,
  owes,
  placeOf,
  problemOf,
  refreshAfter,
  stamp,
  stillLate,
  willPass,
} from "item-pages";
import { ItemsFailed } from "item-pages/format";
import type { Problem } from "item-pages/format";

import { listItems } from "../contracts/items.ts";
import { chosenFrom, known } from "./accounts.ts";
// Issues over every Jira site at once. The sites are asked side by side, and one that fails or hangs is a
// line in `problems` while the others' rows are there.
import { settledOn } from "./desk.ts";
import { unsupportedIn } from "./jql.ts";
import { askAll, REFRESH } from "./list-ask.ts";
import { viewIn } from "./views.ts";

/** Each line once. */
const once = (problems: readonly Problem[]) => [
  ...new Map(problems.map((one) => [JSON.stringify(one), one])).values(),
];

export const listItemsLive = implement(listItems, (input) =>
  Effect.gen(function* list() {
    const began = yield* Clock.currentTimeMillis;
    const unsupported = unsupportedIn(input);
    const nothing = {
      items: [],
      problems: [],
      read_at: stamp(began),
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
    const view = input.view === undefined ? undefined : viewIn(input.view);
    if (view instanceof ItemsFailed) {
      return yield* view;
    }
    const found = yield* Effect.result(known);
    if (found._tag === "Failure") {
      yield* owes(ACCOUNTS);
      return { ...nothing, problems: [problemOf(found.failure)] };
    }
    const { problems } = found.success;
    if (problems.some(willPass)) {
      yield* owes(ACCOUNTS);
    }
    const wanted = yield* chosenFrom(found.success, input.sources);
    // A saved filter is on one site and one person's: nobody else is asked for it.
    const chosen = wanted.filter(
      ({ source }) => view === undefined || source === view.source
    );
    if (view !== undefined && chosen.length === 0 && problems.length === 0) {
      return yield* invalid(
        "This view is of a site that is not among those asked: jira::items::sources names them."
      );
    }
    // Of an account nobody asked for there is nothing to say.
    const isAllFound = wanted.length === (input.sources?.length ?? Number.NaN);
    const unknown = isAllFound || (view && chosen.length > 0) ? [] : problems;
    const heard = yield* askAll(found.success, chosen, {
      ends: began + ANSWERS_WITHIN,
      input,
      place,
      view: view?.filter,
    });
    const answers = heard.flatMap((each) => each.answers);
    const page = merged(
      input,
      place,
      answers.map(({ value }) => value)
    );
    const { late, problems: alsoLate } = stillLate(answers);
    const said = once([
      ...unknown,
      ...heard.flatMap((each) => each.problems),
      ...alsoLate,
    ]);
    const isCut = heard.some((each) => each.isCut);
    // Until Jira's search knows of a change that was made here, the list is worth another look sooner.
    const settled = yield* Effect.all(
      chosen.map(({ host }) => settledOn(host))
    );
    const soon = Math.max(0, ...settled) - began;
    const log = yield* EvlogLogger;
    log.set({
      jira: {
        found: page.items.length,
        late: late !== undefined,
        problems: said.length,
        sources: chosen.length,
      },
    });
    return {
      ...given({
        late,
        // Nothing came of this page: it is the same place again.
        next: answers.length === 0 ? input.cursor : nextOf(input, page, isCut),
      }),
      items: page.items,
      problems: said,
      read_at:
        answers.length === 0
          ? stamp(began)
          : stamp(Math.min(...answers.map(({ at }) => at))),
      refresh_after_ms: yield* refreshAfter(
        chosen,
        soon > 0 ? Math.min(REFRESH, soon) : REFRESH,
        true
      ),
      unsupported,
    };
  })
);
