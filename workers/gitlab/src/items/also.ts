// What a change does besides, for the person to read before they press it: the page's words for what the
// lines of the functions that ask say (`follows` in contracts/*.ts). What a line can only know from the text
// somebody types, whom it names or which issues it closes, is not here: nobody has typed it yet.
import type { Item } from "item-pages/format";

import type { Merges } from "../follows-merge.ts";

/** Whether GitLab merges it by itself once nothing is missing: `unknown` counts as if it may. */
export type Auto = "not_set" | "set" | "unknown";

/** What a pipeline that this starts can do. */
export const STARTS =
  "Can start a pipeline, which may deploy, use paid CI and stop older pipelines";
/** A pipeline that ends well can be the last thing another merge waited for. */
const FOLLOWS = "A merge that waits for that pipeline may follow by itself";
const SECRETS =
  "Runs the code of a fork with this project's secrets, if it comes from one";

/** What this can set off while it is set to merge by itself, or while nobody knows. */
export const setsOff = (auto: Auto): readonly string[] => {
  if (auto === "not_set") {
    return [];
  }
  return [
    auto === "set"
      ? "It is set to merge by itself, and this can set that off, which may deploy"
      : "GitLab does not say whether it is set to merge by itself: if it is, this can set that off, which may deploy",
  ];
};
export const reviewSetsOff = (auto: Auto) =>
  setsOff(auto).map((line) => `With an approval: ${line}`);

export const CLOSES = [
  "Stops its environments, whose jobs then run",
  "Cancels its merge, if it is set to merge by itself",
];
export const REOPENS = ["Removes its approvals", STARTS];
export const readies = (auto: Auto) => [
  "It can be merged from then on",
  "May ask Code Owners for a review",
  STARTS,
  ...setsOff(auto),
];
export const REBASES = [
  "Rebases it, so its commits are new ones and whoever works on its branch has to fetch it again",
  "Cancels its merge, if it is set to merge by itself, and may undo its approvals",
];
export const rebaseStarts = (isFork: boolean) => [
  STARTS,
  FOLLOWS,
  ...(isFork ? [SECRETS] : []),
];
export const LEAVES_TRAIN = [
  "In a merge train it leaves the train: its pipeline there is cancelled, and those behind it start new ones, which may deploy",
];
export const reruns = (ref: string) => [
  "The jobs that run again may deploy and use paid CI",
  FOLLOWS,
  ...(ref.startsWith("refs/merge-requests/") ? [SECRETS] : []),
];

const GONE = "It is gone for good, for everyone";
export const deletes = (kind: Item["kind"]) =>
  kind === "issue"
    ? [GONE]
    : [
        GONE,
        "If it began an open thread, that no longer holds up the merge, also not one that is set to happen by itself",
      ];

export const LABELS_ALSO = [
  "On a paid plan a label like a::b takes the place of any other a:: label",
];
export const PEOPLE_ALSO = [
  "GitLab Free keeps only the first of several people",
];
/** Being assigned lets somebody read a confidential issue, whoever they are. */
export const readsIssue = (isConfidential: boolean | null | undefined) => {
  if (isConfidential === false) {
    return [];
  }
  return [
    isConfidential === true
      ? "The issue is confidential, and whoever is assigned can read it"
      : "If the issue is confidential, whoever is assigned can read it",
  ];
};

/** What may run once it is merged, with the first environment that is up; `isQuiet` where CI/CD is off. */
const runsSaid = (
  isQuiet: boolean,
  [first, ...rest]: readonly string[] = []
): string => {
  if (first === undefined) {
    return isQuiet ? "Another service may deploy what is merged" : STARTS;
  }
  const deploys = `Can deploy to ${first}${rest.length === 0 ? "" : ` and ${rest.length} more`}`;
  return isQuiet ? deploys : `${deploys}, use paid CI and stop older pipelines`;
};

/** What a merge brings with it, by what its line says of the same (`followsMerge`). */
export const merges = (
  {
    ci_off,
    deploys_to,
    is_later = false,
  }: Omit<Merges, "remove_source_branch">,
  {
    mayRebase,
    maySquash,
  }: { readonly mayRebase: boolean; readonly maySquash: boolean }
): readonly string[] => {
  const isQuiet = ci_off === true && !is_later;
  const hasNoStop = !is_later && (ci_off === true || deploys_to?.length === 0);
  return [
    runsSaid(isQuiet, deploys_to),
    "Closes the issues it says it closes",
    ...(hasNoStop ? [] : ["Stops the environments of its branch"]),
    "Other merge requests set to merge into the same branch may go in or be stopped",
    "Deleting its branch moves up to four merge requests that go into it, and cancels merges set to go there",
    ...(maySquash
      ? ["GitLab does not say whether it squashes: its commits may become one"]
      : []),
    ...(mayRebase
      ? ["GitLab may rebase its commits onto the target first"]
      : []),
  ];
};
