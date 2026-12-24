// What the lander (scripts/lander.ts) does about GitHub's stacks. A pull request opened on another's
// branch can be grouped with it as a stack, and GitHub's merge call answers 403 for every pull
// request in one. The lander dissolves the stack and merges as it always does: the call that takes
// stacks (`merge-async`) also rebases the pull requests above and pushes their branches itself, so
// the heads their checks passed on, and their approvals, would be gone. Dissolving changes no head
// and no base; what was above the one that landed is then given `main` here.
import { Schema } from "effect";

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

/**
 * What GitHub says once a dissolve seemed to work: the stack the pull request is in, if any. In
 * another one, it was put there since the queue was read, and the next run dissolves that.
 */
export const afterDissolve = (stack: number, stackNow: string): Dissolved => {
  if (stackNow === "") {
    return { kind: "gone" };
  }
  return stackNow === String(stack)
    ? {
        kind: "refused",
        reason: `GitHub still has it in stack ${stackNow} after the lander dissolved that, and merges no pull request of a stack the way the lander does: unstack it on its page, then queue it again`,
      }
    : { kind: "wait" };
};

/**
 * Takes a pull request out of its stack; the stack's open pull requests keep their heads and bases.
 * GitHub leaves in place what it cannot take out, and answers 404 to a token it does not let see
 * the stack, so what counts is the pull request read again.
 */
export const dissolve = (number: number, stack: number): Dissolved => {
  try {
    api(["-X", "POST", `repos/${repo()}/stacks/${stack}/unstack`]);
  } catch (error) {
    throwIfRateLimited();
    const failure = dissolveFailure(
      error instanceof Error ? error.message : String(error)
    );
    if (failure.kind !== "gone") {
      return failure;
    }
  }
  try {
    return afterDissolve(
      stack,
      api([`repos/${repo()}/pulls/${number}`, "--jq", '.stack.number // ""'])
    );
  } catch {
    throwIfRateLimited();
    return { kind: "wait" };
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

/** A pull request on the branch of one that landed. */
export interface Above {
  readonly number: number;
  /** Whether it holds the very head that landed; undefined when GitHub did not say. */
  readonly holdsLanded: boolean | undefined;
}

const rebase = (from: string): string =>
  `\`git fetch origin && git rebase --onto origin/main ${from}\``;

/** The rebase that leaves the one above only its own commits, as far as GitHub said what it holds. */
const rebaseAdvice = (landed: Landed, holds: Above["holdsLanded"]): string => {
  const earlier = `naming the last commit in it that is not its own: ${rebase("<that commit>")}`;
  if (holds === undefined) {
    return `It may still carry the commits of #${landed.number}. Rebase it to keep only its own: ${rebase(landed.head)}, or, if it was built on an earlier push of #${landed.number}, ${earlier}.`;
  }
  return holds
    ? `It still carries the commits of #${landed.number}. Rebase it to keep only its own: ${rebase(landed.head)}.`
    : `It carries commits of an earlier push of #${landed.number}, not the head that landed. Rebase it to keep only its own, ${earlier}.`;
};

/** What the one above is told. Its rebase is its owner's: a push from here would start no CI. */
export const aboveComment = (landed: Landed, above: Above): string =>
  [
    `#${landed.number}, which this was opened on, landed as ${landed.sha}, so the lander gives this \`main\` as its base. If it still shows another, unstack it on its page and run \`gh pr edit ${above.number} --base main\`.`,
    rebaseAdvice(landed, above.holdsLanded),
    `Then push, and run \`pnpm land ${above.number}\` once its checks pass.`,
  ].join(" ");

// One pull request above takes three calls; reading which there are takes one, and starting the
// lander again after them two.
const CALLS_ABOVE = 6;

/** Whether the time left covers one more pull request above and the lander's restart. */
export const mayRetarget = (nowMs: number, deadlineMs: number): boolean =>
  deadlineMs - nowMs >= CALLS_ABOVE * GH_TIMEOUT_MS;

const AboveSchema = Schema.Struct({
  head: Schema.String,
  number: Schema.Int,
});
const decodeAbove = Schema.decodeUnknownSync(
  Schema.fromJsonString(AboveSchema)
);

const holdsLanded = (landed: Landed, head: string): boolean | undefined => {
  try {
    return (
      api([
        `repos/${repo()}/compare/${landed.head}...${head}?per_page=1`,
        "--jq",
        ".status",
      ]) === "ahead"
    );
  } catch {
    throwIfRateLimited();
    return undefined;
  }
};

/** The comment first: a pause after it leaves the owner knowing what to do, one before it nothing done. */
const retarget = (landed: Landed, above: typeof AboveSchema.Type): void => {
  const { number } = above;
  const said = attemptApi([
    `repos/${repo()}/issues/${number}/comments`,
    "-f",
    `body=${aboveComment(landed, { holdsLanded: holdsLanded(landed, above.head), number })}`,
  ]);
  const retargeted = attemptApi([
    "-X",
    "PATCH",
    `repos/${repo()}/pulls/${number}`,
    "-f",
    "base=main",
  ]);
  console.log(
    `#${number} was on ${quoted(landed.branch)} of #${landed.number}: ${retargeted ? "it now merges into main" : "GitHub did not take main as its base"}${said ? "" : ", and the comment saying so could not be posted"}`
  );
};

/**
 * Tells the open pull requests on the branch of one that landed what to rebase, and gives them
 * `main`. What is not reached, `pnpm land` says when it is run on the one above.
 */
export const retargetAbove = (landed: Landed, deadlineMs: number): void => {
  if (!mayHaveAbove(landed, repo())) {
    return;
  }
  const outOfTime = (what: string): boolean => {
    const out = !mayRetarget(Date.now(), deadlineMs);
    if (out) {
      console.log(
        `The time left does not cover ${what} on the branch of #${landed.number}`
      );
    }
    return out;
  };
  if (outOfTime("what is")) {
    return;
  }
  try {
    const above = lines(
      api([
        `repos/${repo()}/pulls?state=open&base=${encodeURIComponent(landed.branch)}&per_page=100`,
        "--jq",
        ".[] | {number, head: .head.sha}",
      ])
    ).map((line) => decodeAbove(line));
    for (const each of above) {
      if (outOfTime(`#${each.number}, which is`)) {
        return;
      }
      retarget(landed, each);
    }
  } catch (error) {
    throwIfRateLimited();
    console.log(
      `Reading what is on the branch of #${landed.number} (${short(landed.head)}) failed: ${firstLine(String(error))}`
    );
  }
};
