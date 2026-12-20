import * as Atom from "effect/reactivity/Atom";
import { action, query } from "iii-effect-ui";

import { get, list, saved, transcribe } from "../../src/contracts.ts";

export const captures = query(list, {}, [saved.id, transcribe.id]);
export const detail = Atom.family((id: string) =>
  query(get, () => ({ id }), [transcribe.id])
);
export const speech = action(transcribe);

export const when = (createdAt: number) =>
  new Date(createdAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
