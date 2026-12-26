// Until this visit's lists are there the page shows those of the last one, says so, and lets nothing
// be pressed that changes something. Each row waits only for the list it comes from.
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { standingOf, visit } from "iii-effect-ui";
import {
  LastUpdate,
  useAtomRefresh,
  useAtomValue,
  useStanding,
} from "iii-effect-ui/react";

import { isOld } from "./last-visit.ts";
import { agoOf } from "./one-flow/status.ts";
import { installed, shown, snapshot } from "./state.ts";
import { stepRows } from "./steps-state.ts";

type List = Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>;

/** Whether what a list shows was read before this visit: its rows can't be acted on yet. */
export const useIsOld = (list: List): boolean =>
  isOld(useAtomValue(list), useAtomValue(visit));

/** When what a list shows was read, in one sentence, for one that could not be read again. */
export const useReadWhen = (list: List, now: number): string | undefined => {
  const standing = useStanding(useAtomValue(list));
  return "at" in standing
    ? `What's shown was read ${agoOf(standing.at, now)}.`
    : undefined;
};

/**
 * The page's one line about reading, while something shown is from the last visit. A list that could
 * not be read has a notice in the page instead, with Try again.
 */
export const Updating = () => {
  const lists = useAtomValue(snapshot);
  const all: readonly AsyncResult.AsyncResult<unknown, unknown>[] = [
    lists,
    useAtomValue(stepRows),
    useAtomValue(installed),
  ];
  const now = useAtomValue(visit);
  const refresh = useAtomRefresh(shown);
  // Without the lists no row is shown, and where they could not be read their notice says how old
  // the page is.
  if (!AsyncResult.isSuccess(lists)) {
    return null;
  }
  const updating = all.find(
    (each) =>
      AsyncResult.isSuccess(each) && standingOf(each, now).kind === "updating"
  );
  return updating === undefined ? null : (
    <LastUpdate onRetry={refresh} result={updating} />
  );
};
