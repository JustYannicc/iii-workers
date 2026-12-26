// What a change of a merge request needs to run without asking, beside the project being the person's
// own: asked before the change is made (mr-changes.ts), and before a page offers it (items/free.ts).
import { Effect } from "effect";

import { MergeRequest } from "./contracts.ts";
import type { editMr } from "./contracts.ts";
import { allNamed } from "./contracts/people.ts";
import { newTitle } from "./follows.ts";
import { branchAt, startsNothing } from "./no-pipeline.ts";
import {
  comesFromHere,
  leavesOut,
  mergesNothing,
  namesNobody,
  takesNobodyOff,
} from "./own.ts";
import type { Condition } from "./own.ts";
import { get, mrAt } from "./requests.ts";

/** In the order it is judged. */
export const editsAlone = (
  input: typeof editMr.input.Type
): readonly Condition[] => [
  leavesOut(
    input.state === "close",
    "closing it stops its environments, which runs their jobs"
  ),
  // Another target, a title without Draft and opening it again each may start a pipeline.
  ...([input.state, input.target_branch, newTitle(input)].some(
    (one) => one !== undefined
  )
    ? [
        comesFromHere(input.iid),
        ...startsNothing(({ account, id }) =>
          get(account, mrAt(id, input.iid), MergeRequest).pipe(
            Effect.map(({ source_branch, target_branch }) => [
              branchAt(source_branch),
              branchAt(input.target_branch ?? target_branch),
            ])
          )
        ),
      ]
    : []),
  takesNobodyOff((project) => mrAt(project, input.iid), input),
  mergesNothing(input.iid),
  namesNobody([input.title, input.description], ...allNamed(input)),
];
