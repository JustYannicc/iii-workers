// What follows a merge, in words of each length. It ends its branch or keeps it, closes issues, stops
// environments, and pushes to its target. Every length says all of it, but for what cannot be: with
// CI/CD off no pipeline runs and no environment stops, though another service may still deploy what is
// pushed, and where no environment is up none stops. Of one set for later nobody knows what is true by
// then, so its line says both. A short line says once what the deleted branch and the push do to other
// merge requests.
import { BRIEF, FULL, quoted, SMALL, SPARE } from "./words.ts";
import type { Phrase, Room, Say } from "./words.ts";

export interface Merges {
  /** CI/CD is off for the project. */
  readonly ci_off?: boolean | undefined;
  /** The environments that are up, by name; undefined when nobody knows. */
  readonly deploys_to?: readonly string[] | undefined;
  /** It is set to merge once its pipeline passes. */
  readonly is_later?: boolean | undefined;
  readonly remove_source_branch: boolean;
  readonly squash?: boolean | undefined;
}

/** Room for `"production"` whole, also where every other text is at its shortest. */
const NAME = 14;
/**
 * `"production" or others`: the first that is up. A pipeline may also go to one that is not, so it never
 * stands alone. Left out where the line has no room even for the name.
 */
const named = (
  { deploys_to = [] }: Merges,
  most: number,
  { texts }: Pick<Room, "texts">
) => {
  const [first] = deploys_to;
  return first === undefined || !texts
    ? ""
    : ` ${quoted(first, Math.max(most, NAME))} or others`;
};

/** One phrase written by the length it is said in. */
const inEach = (write: (say: Say) => string): Phrase => ({
  brief: write(BRIEF),
  full: write(FULL),
  small: write(SMALL),
  spare: write(SPARE),
});

export const followsMerge = (merges: Merges, most: number, room: Room) => {
  const { is_later = false, remove_source_branch, squash } = merges;
  const to = named(merges, most, room);
  const deploys = `deploy${to === "" ? "" : ` to${to}`}`;
  const DEPLOYS = `DEPLOY${to === "" ? "" : ` TO${to.replace(/or others$/u, "OR OTHERS")}`}`;
  const runs = (say: Say) =>
    merges.ci_off === true && !is_later
      ? say({
          brief: `, ${DEPLOYS}`,
          full: `. May ${deploys}`,
          small: `, ${deploys}`,
          spare: `, ${deploys}`,
        })
      : say({
          brief: `, ${DEPLOYS}, PAID CI, STOP CI`,
          full: `. May ${deploys}, use paid CI, stop older pipelines`,
          small: `, ${deploys}, use paid CI, stop CI`,
          spare: `, ${deploys}, use paid CI, stop old CI`,
        });
  const stops = (say: Say) =>
    !is_later && (merges.ci_off === true || merges.deploys_to?.length === 0)
      ? ""
      : say({
          brief: "+ENVS",
          full: ", stops environments",
          small: ", envs",
          spare: ", stops environments",
        });
  // Where nobody settled it; in full words and in capitals it stands with the commit.
  const may = squash === undefined ? "May squash," : "May";
  return inEach((say) =>
    remove_source_branch
      ? say({
          brief: `ENDS BRANCH+ISSUES${stops(say)}, MAY MOVE/CANCEL/MERGE MRS${runs(say)}`,
          full: `Deletes its branch, retargets up to 4 MRs into that, cancels set merges into it. Closes issues${stops(say)}. Other set merges into its target may go or stop${runs(say)}`,
          small: `Ends branch, issues${stops(say)}. ${may} move/cancel/merge MRs${runs(say)}`,
          spare: `Deletes branch, retargets MRs, cancels set merges. Closes issues${stops(say)}. ${may} merge/cancel others${runs(say)}`,
        })
      : say({
          brief: `KEEPS BRANCH, ENDS ISSUES${stops(say)}, MAY MERGE/CANCEL OTHERS${runs(say)}`,
          full: `Keeps its branch. Closes issues${stops(say)}. Other set merges into it may go or stop${runs(say)}`,
          small: `Keeps branch, ends issues${stops(say)}. ${may} merge/cancel others${runs(say)}`,
          spare: `Keeps its branch. Closes issues${stops(say)}. ${may} merge/cancel others${runs(say)}`,
        })
  );
};
