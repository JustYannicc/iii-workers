// What stays the person's own: the pages and spaces they starred, which nobody else is told of.
import { textAt } from "atlassian";
import type { Given } from "atlassian";

import type { ConfluenceMarks } from "./refusing.ts";

/** Any other relation is one apps keep, between any two people, pages or spaces. */
const ownStar = (given: Given) => {
  if (textAt(given, "relationName") !== "favourite") {
    return "relationName is taken as favourite only: any other is an app's, and nobody could say what follows";
  }
  if (
    textAt(given, "sourceType") !== "user" ||
    textAt(given, "sourceKey") !== "current"
  ) {
    return "sourceType has to be user and sourceKey current: these are the person's own stars";
  }
  return textAt(given, "targetType") === "user"
    ? "targetType has to be content or space"
    : undefined;
};
const VERSIONS = "a star is on the thing, not on one version of it";
const star = {
  mark: "nobody_else",
  refusedFor: ownStar,
  takes: ["relationName", "sourceKey", "sourceType", "targetKey", "targetType"],
  without: {
    sourceStatus: VERSIONS,
    sourceVersion: VERSIONS,
    targetStatus: VERSIONS,
    targetVersion: VERSIONS,
  },
} as const;

export const own: ConfluenceMarks = {
  "api-v1::create-relationship": {
    ...star,
    why: "Only the person's own list of starred pages and spaces.",
  },
  "api-v1::delete-relationship": {
    ...star,
    keeps:
      "The page or space stays, and confluence::api-v1::create-relationship puts the star back.",
    why: "Only the person's own list; the page or space itself stays.",
  },
};
