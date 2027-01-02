// A merge request that waits to merge by itself taken back, and one put onto its target branch. Each is
// two functions: one for the person's own projects, one that asks first (split).
import { Schema } from "effect";

import { REWRITES, TRAIN } from "../api-table.ts";
import { who } from "../follows.ts";
import { ending, FOLLOWS, MAY_RUN, MAY_START, SECRETS, told } from "../said.ts";
import { fitted } from "../words.ts";
import { split, STARTS_NOTHING } from "./asking.ts";
import { asOf, mr, mrOf } from "./mr-changes.ts";
import { answered, NotDone } from "./not-done.ts";
import { optional, Sha } from "./shapes.ts";

export const {
  contract: stopAutoMergeAny,
  describe: describeStopAutoMergeAny,
  own: stopAutoMerge,
} = split({
  title: "Stop an automatic merge",
  when: "the project has no merge trains",
  description:
    "Stops a GitLab merge request from merging by itself once its checks pass. It stays open. unchanged is true when it was not set to, or merged before.",
  fails: NotDone,
  id: "gitlab::mr::stop-auto-merge",
  input: Schema.Struct(mr),
  line: ({ account: as, ...which }) =>
    fitted(
      (most, say) =>
        `Stop ${mrOf(which, most, say)} from merging by itself${ending(say, TRAIN, MAY_RUN, told(who("followers")))}`,
      as
    ),
  output: Schema.Struct(answered),
});

export const {
  contract: rebaseMrAny,
  describe: describeRebaseMrAny,
  own: rebaseMr,
} = split({
  title: "Rebase a merge request",
  when: `it comes from another branch of this project than the default one, ${STARTS_NOTHING}, and no open merge request is set to merge by itself`,
  description:
    "Rebases a GitLab merge request: puts its commits onto its target branch as that is now, which rewrites its branch. GitLab does it in the background, so this waits for it some ten seconds; rebasing true means that it still runs, or that GitLab does not say yet what became of it. A refusal says why.",
  fails: NotDone,
  id: "gitlab::mr::rebase",
  input: Schema.Struct({
    ...mr,
    sha: Sha.annotate({
      description:
        "The head commit that was read, whole (sha of gitlab::mr::diff or ::view). Nothing is rebased when it is no longer the head.",
    }),
  }),
  line: ({ account: as, sha, ...which }) =>
    fitted(
      (most, say) =>
        `Rebase ${mrOf(which, most, say)}${asOf(say, sha)}${ending(say, REWRITES, SECRETS, told(who("followers")), FOLLOWS, MAY_START)}`,
      as
    ),
  output: Schema.Struct({
    ...answered,
    rebasing: Schema.Boolean.annotate({
      description:
        "GitLab still rebases it, or does not say yet what became of it: read the merge request again in a moment, and do not send this again meanwhile.",
    }),
    sha: optional(
      Schema.String,
      "Its head commit after that. Missing while GitLab still rebases it."
    ),
  }),
});
