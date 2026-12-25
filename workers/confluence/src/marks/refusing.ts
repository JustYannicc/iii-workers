// What every entry of the marks is made of, and the writes that always refuse, each by its id: a
// reason they share is said once.
import type { Asks, Marks } from "atlassian";

import type { Fails, Needs, Site } from "../names/reads.ts";

export type ConfluenceMarks = Marks<Site, Fails, Needs>;
export type ConfluenceAsks = Asks<Site, Fails, Needs>;

/** One entry per id, all refusing for the same reason. */
export const refusing = (
  why: {
    readonly mark: "administers" | "sends";
    readonly refuses: string;
    readonly route: string;
    readonly why: string;
  },
  ids: readonly string[]
): ConfluenceMarks => Object.fromEntries(ids.map((id) => [id, why]));

/** Fields nobody would be shown the effect of, or that change only the answer. */
export const ONLY_THE_ANSWER = "it changes only what is answered";
