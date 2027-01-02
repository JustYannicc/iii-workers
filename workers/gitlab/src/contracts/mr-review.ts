// A review sent as one: comments on lines, a text, and an approval or not. As two functions: one for the
// person's own projects, one that asks. That one can hold more comments than a line has room for, so the
// person reads how many there are where they do not fit, and every review of it runs only once they were
// shown the whole call, as a commit does (commit.ts).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import {
  askedWithTotals,
  bare,
  cut,
  cutName,
  elseTotals,
  exact,
  joined,
  line,
  named,
  nothing,
  own,
  shorter,
  takesOnly,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { MAY_RUN, MERGES, searched } from "../said.ts";
import { mentionsIn, quickActionIn } from "../texts.ts";
import { anyOf, anywhere, AskFailure, ASKS, inTheirOwn } from "./asking.ts";
import { LineNotPlaced } from "./line-not-placed.ts";
import { mr } from "./mr-changes.ts";
import { answered, NotDone } from "./not-done.ts";
import { Line, wrongLine } from "./on-line.ts";
import type { LineSeen } from "./on-line.ts";
import { optional, Sha } from "./shapes.ts";

/** Each is a request or two, and a caller waits 30 seconds. */
const MOST = 20;

const Comment = Schema.Struct({
  body: Schema.NonEmptyString.annotate({
    description: "The comment, Markdown, without /commands.",
  }),
  on: Line,
});
const Review = Schema.Struct({
  ...mr,
  approve: optional(
    Schema.Boolean,
    "true: approve it too, once the comments are out."
  ),
  body: optional(
    Schema.NonEmptyString,
    "What the review says on the whole, Markdown, without /commands."
  ),
  comments: optional(
    Schema.Array(Comment).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MOST)
    ),
    `Comments on lines of the diff, ${MOST} at most.`
  ),
  sha: optional(
    Sha,
    "With approve: the head commit that was read, whole. When it is no longer the head, nothing is sent."
  ),
});
type Call = typeof Review.Type;

const COMMAND =
  "a line of one of its texts begins with a slash and a word, which GitLab may carry out as a command: use the function that does it, or put a blank before the slash";

/** What neither function takes. */
const wrongly = ({ approve, body, comments = [], sha }: Call) => {
  if (approve !== true && body === undefined && comments.length === 0) {
    return "it says nothing: give comments, body or approve";
  }
  if ((approve === true) !== (sha !== undefined)) {
    return "sha goes with approve, and approve needs it: the head that was read";
  }
  return [body, ...comments.map((one) => one.body)].some(
    (text) => quickActionIn(text) !== undefined
  )
    ? COMMAND
    : comments.map(({ on }) => wrongLine(on)).find((why) => why !== undefined);
};

/** An unchanged line has two numbers: `line 18 (17 before)`. */
const numberSaid = (
  fresh: number | undefined,
  old: number | undefined
): Said => {
  if (fresh === undefined) {
    return line`${old ?? 0} before`;
  }
  return old === undefined ? line`${fresh}` : line`${fresh} (${old} before)`;
};
const placeSaid = (on: LineSeen) => {
  const { old_path, start_new_line, start_old_line } = on;
  const from =
    start_new_line === undefined && start_old_line === undefined
      ? nothing
      : line` from ${numberSaid(start_new_line, start_old_line)}`;
  const was = old_path === undefined ? nothing : line` (was ${bare(old_path)})`;
  return line`${bare(on.path)}${was} line ${numberSaid(on.new_line, on.old_line)}${from}`;
};

/** The diffs the lines were read in: mostly one. */
const diffsSaid = (comments: readonly { readonly on: LineSeen }[]) => {
  const diffs = new Map(
    comments.map(({ on: { head_sha, version } }) => [
      `${head_sha} ${version ?? ""}`,
      line`${bare(head_sha.slice(0, 7))}${version === undefined ? nothing : line` version ${Number(version)}`}`,
    ])
  );
  return diffs.size === 0
    ? nothing
    : line`, diff at ${joined([...diffs.values()])}`;
};

/** Whom it tells, and what an approval sets off: none of it is in the call, so every length says it. */
const followsSaid = ({ approve, body, comments = [] }: Call) => {
  const { isMore, text } = searched([body, ...comments.map((one) => one.body)]);
  const more = isMore
    ? shorter(
        own(", maybe others its long texts name"),
        own(", maybe others its long texts name"),
        own(", MAYBE OTHERS")
      )
    : nothing;
  const people = joined([
    ...mentionsIn(text).map(bare),
    shorter(own("followers"), own("followers"), own("FOLLOWERS")),
  ]);
  const tells = line`${shorter(own("Tells "), own("Tells "), own("TELLS "))}${people}${more}`;
  const said: readonly Said[] =
    approve === true
      ? [
          shorter(own(MERGES.full), own(MERGES.full), own(MERGES.brief)),
          shorter(own(MAY_RUN.full), own(MAY_RUN.full), own(MAY_RUN.brief)),
          tells,
        ]
      : [tells];
  return line`. ${joined(said, shorter(own(". "), own(". "), own(", ")))}`;
};

const accountSaid = ({ account: as }: Call) =>
  as === undefined
    ? shorter(own("default account"), own("default"))
    : shorter(line`account ${exact(as)}`, exact(as));

const review = askedWithTotals(
  Review,
  (call) => {
    const { account: as, approve, body, comments = [], sha = "" } = call;
    const { iid, project, title_now } = call;
    const where = line`Review MR !${iid} ${cutName(title_now)} of GitLab ${bare(project)}`;
    const approved =
      approve === true
        ? line`, APPROVE it at ${bare(sha.slice(0, 7))}`
        : nothing;
    const text = body === undefined ? nothing : line`, saying ${cut(body)}`;
    const follows = followsSaid(call);
    const each = comments.map(
      (one) => line`${cut(one.body)} at ${placeSaid(one.on)}`
    );
    const all =
      each.length === 0
        ? nothing
        : line`, commenting ${joined(each)}${diffsSaid(comments)}`;
    return elseTotals(
      line`${where}${approved}${text}${all}${follows}. As ${accountSaid(call)}`,
      {
        actsFor: { account: as },
        always: line`${where}${approved}${text}${follows}`,
        parts: [
          named(
            comments.map(({ body: words, on }, at) =>
              [`${at + 1}.`, on.path, on.new_line ?? on.old_line, words].join(
                " "
              )
            ),
            "comment on a line",
            "comments on lines"
          ),
        ],
      }
    );
  },
  wrongly,
  "send fewer comments at once, or name fewer people in them"
);

const id = "gitlab::mr::review";
const DOES =
  "Sends a review of a GitLab merge request as one: up to 20 comments on lines, a text, and an approval or not. Each comment is written on the diff its line was read in. When that diff does not have an added or removed line, nothing is sent; whether it has an unchanged one only GitLab says. After a push GitLab may move a comment to the newest diff, and this does not know where it stands then. Other drafts of the account on that merge request are left alone. Many comments can take longer than a caller waits, and it goes on all the same: after a timeout read gitlab::mr::discussions before sending it again.";
const NOT_PLACED = [LineNotPlaced, NotDone] as const;
const output = Schema.Struct({
  ...answered,
  approved: Schema.Boolean,
  comments: Schema.Int.annotate({
    description:
      "How many comments went out, its text among them. Where each stands after a push gitlab::mr::discussions says.",
  }),
});

export const reviewMr = inTheirOwn({
  title: "Review a merge request",
  description: DOES,
  fails: Schema.Union(NOT_PLACED),
  id,
  input: takesOnly(Review).check(
    Schema.makeFilter((call: Call) => wrongly(call) ?? true)
  ),
  output,
  when: "the call names nobody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20), and with approve the merge request is not set to merge by itself",
});

export const reviewMrAny = defineFunction({
  title: "Review a merge request (asks)",
  approvalDescribe: describeId({ id: anyOf(id) }),
  description: `${DOES} ${anywhere(id)} ${ASKS} It runs only if they were shown the whole call.`,
  error: Schema.Union([AskFailure, ...NOT_PLACED]),
  id: anyOf(id),
  input: review.input,
  onBehalf: "sends",
  output,
});
export const describeReviewMrAny = Object.assign(
  describeContract({ ...reviewMrAny, input: review.described }),
  { line: review.line }
);
