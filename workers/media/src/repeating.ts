// What a job that runs again and again (an hourly sweep) says about failing: once when a
// failure starts or turns into another, and once when it is over. Never on every run, so a
// failure that lasts a week is one line and not 168; never not at all, so it is seen.
import { Effect } from "effect";

/** One run's failure: `key` names what failed and how (the call and its code), `text` says it in words. */
export interface Failed {
  readonly key: string;
  readonly text: string;
}

export type Said = {
  readonly level: "warning" | "info";
  readonly text: string;
} | null;

/** What to say after a run, given the failure the run before ended with. */
export const toSay = (
  what: string,
  before: string | null,
  now: Failed | null
): Said => {
  if (now !== null) {
    return now.key === before
      ? null
      : { level: "warning", text: `${what} fails: ${now.text}` };
  }
  return before === null
    ? null
    : { level: "info", text: `${what} works again` };
};

/** A function to call after each run with its failure, or null: it logs what changed. */
export const reporter = (what: string) =>
  Effect.sync(() => {
    let before: string | null = null;
    return (now: Failed | null): Effect.Effect<void> =>
      Effect.suspend(() => {
        const said = toSay(what, before, now);
        before = now?.key ?? null;
        if (said === null) {
          return Effect.void;
        }
        return said.level === "warning"
          ? Effect.logWarning(said.text)
          : Effect.logInfo(said.text);
      });
  });
