// What a person has to put right in the folder, said in the log: once in the life of the worker,
// since every call meets it again.
import { Effect } from "effect";

const said = new Set<string>();

/** Logs a warning about one vault, unless it was said already. */
export const warnOnce = (dir: string, warning: string) =>
  Effect.suspend(() => {
    const key = `${dir}\0${warning}`;
    if (said.has(key)) {
      return Effect.void;
    }
    said.add(key);
    return Effect.logWarning(`obsidian: ${warning}`);
  });
