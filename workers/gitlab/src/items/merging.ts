// How a merge request goes in, as its functions want to be told: what gitlab::mr::view says of the merge
// goes into the call word for word, so that what is merged is what the person saw, or nothing is.
import { given } from "connect/service";
import { Effect } from "effect";
import { isBoolean } from "effect/Predicate";
import { call } from "iii-effect";
import type { Who } from "item-pages";
import type { Action, Item } from "item-pages/format";

import { viewMr } from "../contracts.ts";
import type { mergeMr } from "../contracts.ts";
import { mergesAlone } from "../own-merge.ts";
import type { Own } from "../own.ts";
import { standsInTheWay } from "../refusals.ts";
import { need, onMr } from "./actions.ts";
import type { Input } from "./actions.ts";
import type { Address } from "./address.ts";
import { merges } from "./also.ts";
import { holds } from "./free.ts";
import type { MrDetail } from "./item-query.ts";
import type { Place } from "./place.ts";

type Merge = typeof mergeMr.input.Type;

export interface Merging {
  /** What the call is fixed to; missing when it was another one by the second look. */
  readonly fixed: Omit<Merge, "remove_source_branch" | "squash"> | undefined;
  /** The plain function would merge it now without asking, and keep its branch. */
  readonly isFree: boolean;
}

/** The ways this project allows, each with its part of the input. */
const waysOf = (mr: MrDetail, place: Place) => {
  const plain = {
    id: place.isFastForward ? "fast-forward" : "merge",
    // The function refuses a plain false where GitLab does not say that it would not squash.
    input: mr.squashOnMerge === false ? { squash: false } : {},
    name: place.isFastForward ? "Fast-forward" : "Merge",
  };
  const squash = {
    id: "squash",
    input: { squash: true },
    name: "Squash and merge",
  };
  // One that squashes by its own setting, or the project's, is not merged otherwise.
  if (mr.squashOnMerge === true || place.squash_option === "always") {
    return [squash];
  }
  return place.squash_option === "never" ? [plain] : [plain, squash];
};

/** What the merge would be, and whether the person's own functions would do it here. */
export const mergingOf = (
  who: Who,
  { iid, scope: project }: Address,
  mr: MrDetail,
  own: Own | undefined,
  isReady: boolean
) =>
  Effect.gen(function* readMerging() {
    const { account } = who;
    const seen = yield* call(viewMr, { account, iid, project });
    const sha = mr.diffHeadSha ?? undefined;
    // All of it is shown from the first look, and none of it may be another one in the call.
    const isSame =
      seen.sha === sha &&
      seen.target_branch === mr.targetBranch &&
      seen.title === mr.title;
    if (sha === undefined || !isSame || seen.checks === undefined) {
      return { fixed: undefined, isFree: false } satisfies Merging;
    }
    const { checks, ci_off, deploys_to, may_rebase, target_branch } = seen;
    const fixed = {
      ...(ci_off !== undefined && { ci_off }),
      ...(deploys_to !== undefined && { deploys_to }),
      ...(may_rebase !== undefined && { may_rebase }),
      account,
      checks,
      iid,
      into: target_branch,
      project,
      sha,
      title_now: mr.title,
    };
    // Its own look, which only reads: nothing else says beforehand what it would refuse. One that can't go
    // in now is not worth it.
    const isFree =
      own !== undefined &&
      isReady &&
      (yield* holds(
        own,
        mergesAlone({ ...fixed, remove_source_branch: false })
      ));
    return { fixed, isFree } satisfies Merging;
  });

/** What a merge does besides. The plain function runs only where none of it can happen. */
const alsoOf = (
  mr: MrDetail,
  place: Place,
  { fixed, isFree }: Merging,
  is_later = false
) =>
  isFree || fixed === undefined
    ? []
    : merges(
        { ...fixed, is_later },
        {
          mayRebase: fixed.may_rebase === true,
          // Then its plain way goes without a word about it, which the function refuses to promise.
          maySquash:
            !isBoolean(mr.squashOnMerge) &&
            place.squash_option !== "always" &&
            place.squash_option !== "never",
        }
      );

const whyBlocked = ({ merge }: Item, { fixed }: Merging) => {
  if (fixed === undefined) {
    return { why: "It changed while it was read. Read it again." };
  }
  if (merge?.state === "ready") {
    return;
  }
  const name = merge?.name;
  return merge?.state === "unknown" || name === undefined
    ? {
        ...given({ name }),
        why: "GitLab is still working out whether it can go in. Try again in a moment.",
      }
    : { name, why: `It can't go in: ${standsInTheWay(name)}.` };
};

/** Merging now, and by itself later while there is something to wait for. */
export const mergeActions = (
  item: Item,
  mr: MrDetail,
  place: Place,
  merging: Merging
): Action[] => {
  const { fixed, isFree } = merging;
  // GitLab names no way to merge it later where nothing is missing. An older one does not say.
  const later = mr.availableAutoMergeStrategies;
  const isLater =
    item.merge?.auto === undefined &&
    fixed !== undefined &&
    (later === undefined || later === null
      ? item.merge?.state === "waiting"
      : later.length > 0 && item.merge?.state !== "ready");
  const how = { asks: true, choices: waysOf(mr, place) };
  const branch = {
    needs: [
      need(
        "remove_source_branch",
        `Delete the branch ${mr.sourceBranch ?? ""}`,
        {
          of: "boolean",
          required: true,
          value: mr.forceRemoveSourceBranch === true,
        }
      ),
    ],
  };
  const input: Input = { ...fixed };
  return [
    onMr(
      "merge",
      isFree,
      // The plain function deletes no branch, so there is nothing to choose.
      isFree ? { ...input, remove_source_branch: false } : input,
      {
        ...how,
        ...(!isFree && branch),
        also: alsoOf(mr, place, merging),
        blocked: whyBlocked(item, merging),
      }
    ),
    ...(isLater
      ? [
          onMr(
            "auto_merge",
            false,
            { ...input, when_pipeline_succeeds: true },
            {
              ...how,
              ...branch,
              also: alsoOf(mr, place, { fixed, isFree: false }, true),
            }
          ),
        ]
      : []),
  ];
};
