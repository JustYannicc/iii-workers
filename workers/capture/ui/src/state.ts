import * as Atom from "effect/reactivity/Atom";
import { action, noAnswer, query } from "iii-effect-ui";
import type { CallFailed } from "iii-effect/contract";

import {
  CaptureError,
  get,
  list,
  saved,
  transcribe,
} from "../../src/contracts.ts";

/** The store is away: what was read before may still be true. */
const unavailable = (failure: CallFailed | CaptureError) =>
  noAnswer(failure) ||
  (failure instanceof CaptureError && failure.reason === "unavailable");

export const captures = query(list, {}, [saved.id, transcribe.id], {
  unavailable,
});
export const detail = Atom.family((id: string) =>
  query(get, { id }, [transcribe.id], { unavailable })
);
export const speech = action(transcribe);

export const when = (createdAt: number) =>
  new Date(createdAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
