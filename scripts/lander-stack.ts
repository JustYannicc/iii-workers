// What the lander (scripts/lander.ts) does about GitHub's stacks. A pull request opened on another's
// branch can be grouped with it as a stack, and GitHub's merge call answers 403 for every pull
// request in one. The lander dissolves the stack and merges as it always does: the call that takes
// stacks (`merge-async`) also rebases the pull requests above and pushes their branches itself, so
// the heads their checks passed on, and their approvals, would be gone. Dissolving changes no head
// and no base; what was above the one that landed is then given `main` here.
import { short } from "./land-decision.ts";
import { GH_TIMEOUT_MS } from "./lander-decision.ts";
import {
  api,
  attemptApi,
  firstLine,
  lines,
  repo,
  throwIfRateLimited,
} from "./lander-io.ts";
import { quoted } from "./lander-queue.ts";

/** What became of a stack: gone, refused for good, or no answer that settles it. */
export type Dissolved =
  | { readonly kind: "gone" }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "wait" };

/**
 * GitHub's answer to a failed dissolve: 404 is a stack already gone; 409 is one being changed, and
 * passes, as a failure of GitHub's or no answer does; any other refusal would only be repeated.
 */
export const dissolveFailure = (message: string): Dissolved => {
  if (/HTTP 404/u.test(message)) {
    return { kind: "gone" };
  }
  const status = /HTTP (?<status>4\d\d)/u.exec(message)?.groups?.status;
  return status !== undefined && status !== "409" && status !== "429"
    ? {
        kind: "refused",
        reason: `it is in a stack GitHub does not let the lander dissolve (HTTP ${status}), and GitHub merges no pull request of a stack the way the lander does: unstack it on its page, then queue it again`,
      }
    : { kind: "wait" };
};

/** Dissolves a stack; its open pull requests keep their heads and bases. */
export const dissolve = (stack: number): Dissolved => {
  try {
    api(["-X", "POST", `repos/${repo()}/stacks/${stack}/unstack`]);
    return { kind: "gone" };
  } catch (error) {
    throwIfRateLimited();
    return dissolveFailure(
      error instanceof Error ? error.message : String(error)
    );
  }
};

/** A pull request that landed, and the branch others may be opened on. */
export interface Landed {
  readonly number: number;
  readonly head: string;
  readonly sha: string;
  readonly branch: string;
  /** Where the branch is: a fork's says nothing about this repository's branch of that name. */
  readonly repository: string;
}

/** Whether pull requests here can be on the branch of the one that landed. */
export const mayHaveAbove = (landed: Landed, repository: string): boolean =>
  landed.repository === repository &&
  landed.branch !== "" &&
  landed.branch !== "main";

/** What the one above is told. Its rebase is its owner's: a push from here would start no CI. */
export const aboveComment = (landed: Landed, retargeted: boolean): string =>
  [
    `#${landed.number}, which this was opened on, landed as ${landed.sha}.`,
    retargeted
      ? "This now merges into `main`."
      : "GitHub did not take `main` as its new base: set it with `gh pr edit --base main`.",
    `It still carries the commits of #${landed.number}, so rebase it to keep only its own: \`git fetch origin && git rebase --onto origin/main ${landed.head}\` (built on an earlier push of #${landed.number}, name that commit instead). Then push, and run \`pnpm land\` once its checks pass.`,
  ].join(" ");

// One pull request above takes two calls; reading which there are takes one, and starting the lander
// again after them two.
const CALLS_ABOVE = 5;

/** Whether the time left covers one more pull request above and the lander's restart. */
export const mayRetarget = (nowMs: number, deadlineMs: number): boolean =>
  deadlineMs - nowMs >= CALLS_ABOVE * GH_TIMEOUT_MS;

const retarget = (landed: Landed, above: number): void => {
  const retargeted = attemptApi([
    "-X",
    "PATCH",
    `repos/${repo()}/pulls/${above}`,
    "-f",
    "base=main",
  ]);
  const said = attemptApi([
    `repos/${repo()}/issues/${above}/comments`,
    "-f",
    `body=${aboveComment(landed, retargeted)}`,
  ]);
  console.log(
    `#${above} was on ${quoted(landed.branch)} of #${landed.number}: ${retargeted ? "it now merges into main" : "GitHub did not take main as its base"}${said ? "" : ", and the comment saying so could not be posted"}`
  );
};

/**
 * Gives `main` to the open pull requests on the branch of one that landed at `head`, and tells each
 * what to rebase. What is not reached, `pnpm land` says when it is run on the one above.
 */
export const retargetAbove = (landed: Landed, deadlineMs: number): void => {
  if (!mayHaveAbove(landed, repo()) || !mayRetarget(Date.now(), deadlineMs)) {
    return;
  }
  try {
    const above = lines(
      api([
        `repos/${repo()}/pulls?state=open&base=${encodeURIComponent(landed.branch)}&per_page=100`,
        "--jq",
        ".[].number",
      ])
    ).map(Number);
    for (const number of above) {
      if (!mayRetarget(Date.now(), deadlineMs)) {
        console.log(
          `The time left does not cover #${number}, which is on the branch of #${landed.number}`
        );
        return;
      }
      retarget(landed, number);
    }
  } catch (error) {
    throwIfRateLimited();
    console.log(
      `Reading what is on the branch of #${landed.number} (${short(landed.head)}) failed: ${firstLine(String(error))}`
    );
  }
};
