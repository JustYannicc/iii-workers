// The writes that always refuse, each listed by its id: a reason they share is said once.
import type { Marks } from "atlassian";

import type { Fails, Needs, Site } from "../names/reads.ts";

export type JiraMarks = Marks<Site, Fails, Needs>;

/** One entry per id, all refusing for the same reason. */
export const refusing = (
  why: {
    readonly mark: "administers" | "sends";
    readonly refuses: string;
    readonly route: string;
    readonly why: string;
  },
  ids: readonly string[]
): JiraMarks => Object.fromEntries(ids.map((id) => [id, why]));
