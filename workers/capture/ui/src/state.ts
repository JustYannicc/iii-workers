import * as Atom from "effect/reactivity/Atom";
import { action, noAnswer, query, tabReturn } from "iii-effect-ui";
import { configChangeId } from "iii-effect/client";
import type { CallFailed } from "iii-effect/contract";

import {
  CaptureError,
  get,
  list,
  saved,
  search,
  status,
  transcribe,
  transcriptionMoved,
} from "../../src/contracts.ts";

/** The store is away: what was read before may still be true. */
const unavailable = (failure: CallFailed | CaptureError) =>
  noAnswer(failure) ||
  (failure instanceof CaptureError && failure.reason === "unavailable");

export const capacity = query(
  status,
  { includeStorage: true },
  [saved, configChangeId("capture"), tabReturn],
  { remember: false, unavailable }
);

export const captures = query(
  list,
  {},
  [saved, transcribe, transcriptionMoved],
  { unavailable }
);
/** The captures after `before`, a `next` or the last one of the list. */
export const olderThan = Atom.family((before: string) =>
  query(search, { before, limit: 50 }, [transcribe, transcriptionMoved], {
    unavailable,
  })
);
/** A whole note is read anew each time: only the list's previews are kept for the next visit. */
export const detail = Atom.family((id: string) =>
  query(
    get,
    { id },
    [
      transcribe,
      {
        filters: { "input.id": { $eq: id } },
        function_id: transcriptionMoved.id,
      },
      // An event can get lost, and the last one has none after it.
      tabReturn,
    ],
    { remember: false, unavailable }
  )
);
export const speech = action(transcribe);

export const when = (createdAt: number) =>
  new Date(createdAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
