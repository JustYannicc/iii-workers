// What a merge needs to run without asking. It pushes to its target, closes issues, ends environments
// and has GitLab look at every other merge request, so each of those has to concern nobody, or not to be
// there. A pipeline of the target may deploy, by a script nobody can tell from a test, so none may be able
// to start; and only the commit that was read goes in.
import { Effect, Schema } from "effect";

import { maybe, ServiceRefused } from "./contracts.ts";
import type { mergeMr } from "./contracts.ts";
import { mayRebase } from "./held.ts";
import { branchAt, CI_FILE, pushStartsNothing } from "./no-pipeline.ts";
import { leavesOut, namesNobody, wholeAt, wholeList, WithId } from "./own.ts";
import type { Condition } from "./own.ts";
import { below, get, mrAt } from "./requests.ts";
import { searched } from "./said.ts";
import { closesIn } from "./texts.ts";

type Merge = typeof mergeMr.input.Type;
type Read = Merge & { readonly sha: string };

const Mr = Schema.Struct({
  author: maybe(WithId),
  description: maybe(Schema.String),
  force_remove_source_branch: maybe(Schema.Boolean),
  sha: maybe(Schema.String),
  source_project_id: maybe(Schema.Int),
  title: Schema.String,
});

/**
 * The commit that was read is still the head, the person opened the merge request, from a branch of the
 * project that stays, and nothing it says names anybody. Another head fails as GitLab's own refusal
 * does: the person has read none of it, so there is nothing to ask them yet.
 */
const isTheirs =
  ({ iid, merge_commit_message, sha }: Read): Condition =>
  (own) =>
    get(own.account, mrAt(own.id, iid), Mr).pipe(
      Effect.flatMap((mr) => {
        if (mr.sha !== sha) {
          return Effect.fail(
            new ServiceRefused({
              reason: `its head is now ${mr.sha ?? "another one"}, not ${sha}, and nothing was done. Read what came since.`,
              service: "GitLab",
              status: 409,
            })
          );
        }
        if (String(mr.source_project_id) !== own.id) {
          return Effect.succeed("it may come from another project");
        }
        if (mr.author?.id !== own.me.id) {
          return Effect.succeed("somebody else opened this merge request");
        }
        // Where nobody chose, the merge says to keep it, and GitLab does.
        return mr.force_remove_source_branch === true
          ? Effect.succeed(
              "the merge request is set to delete its branch once merged"
            )
          : namesNobody([mr.title, mr.description ?? "", merge_commit_message])(
              own
            );
      })
    );

const Committed = Schema.Struct({ id: Schema.String, message: Schema.String });
const Other = Schema.Struct({
  iid: Schema.Int,
  sha: maybe(Schema.String),
  target_branch: Schema.String,
});
const Closed = Schema.Struct({
  author: maybe(WithId),
  iid: maybe(Schema.Int),
  project_id: maybe(Schema.Int),
});

/**
 * What goes along with it is the person's: no message of its commits, which the merge brings to its
 * target, names anybody, and every issue it closes is of this project and theirs. GitLab lists those from
 * the description and the commits, but only a moment after a push, and from the message of the merge not at
 * all: so what the words say has to be in its list. Nor does another open merge request end with it: GitLab
 * marks one as merged whose head is among these commits.
 * https://docs.gitlab.com/api/merge_requests/#list-issues-that-close-on-merge
 */
const takesOnlyTheirs =
  ({ iid, into, merge_commit_message, title_now }: Read): Condition =>
  (own) => {
    const listOf = <A>(rest: string, item: Schema.Codec<A, unknown>) =>
      wholeAt(own.account, below(mrAt(own.id, iid), rest), item);
    return Effect.gen(function* looks() {
      const [commits, issues, open, mr] = yield* Effect.all(
        [
          listOf("/commits", Committed),
          listOf("/closes_issues", Closed),
          wholeList(own, "/merge_requests", Other, { state: "opened" }),
          get(own.account, mrAt(own.id, iid), Mr),
        ],
        { concurrency: 2 }
      );
      if (commits === undefined) {
        return "GitLab does not say what all its commits say";
      }
      const messages = commits.map(({ message }) => message);
      const theirs = new Set(
        (issues ?? [])
          .filter(
            ({ author, project_id }) =>
              author?.id === own.me.id && String(project_id) === own.id
          )
          .map((issue) => `#${issue.iid}`)
      );
      const { isMore, text } = searched([
        title_now,
        mr.description ?? "",
        merge_commit_message,
        ...messages,
      ]);
      if (
        isMore ||
        issues === undefined ||
        issues.length !== theirs.size ||
        !closesIn(text).every((issue) => theirs.has(issue))
      ) {
        return "it may close an issue somebody else opened, or one of another project";
      }
      // One that names no head may be any of them.
      const ids = new Set(["", ...commits.map(({ id }) => id)]);
      const ends = open?.some(
        (other) =>
          other.iid !== iid &&
          other.target_branch === into &&
          ids.has(other.sha ?? "")
      );
      return ends === false
        ? yield* namesNobody(messages)(own)
        : "another open merge request may be merged with it, since its commits are among these";
    });
  };

const PUTS_ONE =
  "it may put a configuration on its target, by which pipelines start";
const Changed = Schema.Struct({
  new_path: Schema.String,
  old_path: Schema.String,
});
/**
 * The merge puts no configuration on its target. Where one side moves a folder to the top, Git may move
 * along what the other side adds to it: so the merge request has no file of that name anywhere, and moves
 * none to the top.
 * https://git-scm.com/docs/git-config#Documentation/git-config.txt-mergedirectoryRenames
 */
const bringsNoCiFile =
  ({ iid }: Read): Condition =>
  (own) =>
    Effect.all(
      [
        wholeAt(own.account, below(mrAt(own.id, iid), "/diffs"), Changed),
        get(
          own.account,
          mrAt(own.id, iid),
          Schema.Struct({ changes_count: maybe(Schema.String) })
        ),
      ],
      { concurrency: 2 }
    ).pipe(
      Effect.map(([files, { changes_count }]) =>
        // GitLab says how many there are, and `1000+` where it does not list them all.
        files !== undefined &&
        String(files.length) === changes_count &&
        files.every(
          ({ new_path, old_path }) =>
            ![new_path, old_path].some(
              (path) => path.split("/").at(-1) === CI_FILE
            ) &&
            (new_path.includes("/") || !old_path.includes("/"))
        )
          ? undefined
          : PUTS_ONE
      )
    );

/** With CI/CD off nothing runs, whatever is brought or up, and GitLab hands out little about it. */
const unlessCiOff =
  (condition: Condition): Condition =>
  (own) =>
    own.place.builds_access_level === "disabled"
      ? Effect.succeed(undefined)
      : condition(own);

/**
 * Its push starts nothing: not by what is on either branch, nor by what the merge brings. No environment is
 * up either, which GitLab stops with its merge request.
 */
const startsNothing = (read: Read): readonly Condition[] => [
  ...pushStartsNothing(read.into, read.sha, branchAt(read.into)),
  unlessCiOff(bringsNoCiFile(read)),
  unlessCiOff((own) =>
    wholeList(own, "/environments", WithId, { states: "available" }).pipe(
      Effect.map((up) =>
        up?.length === 0
          ? undefined
          : "an environment is up, which it may deploy to or stop (gitlab::mr::view names those in deploys_to)"
      )
    )
  ),
];

/** GitLab writes the message by its own words, not by a text of the project's nobody has read here. */
const noTemplate: Condition = ({ place }) =>
  Effect.succeed(
    [place.merge_commit_template, place.squash_commit_template].every(
      (template) => template === null || template === ""
    )
      ? undefined
      : "the project may have a template for the message of a merge, which can close issues or name somebody"
  );

/** The commits that were read go in as they are. */
const rebasesNothing: Condition = ({ place }) =>
  Effect.succeed(
    mayRebase(place)
      ? "GitLab may rebase its commits onto the target before it merges, so others go in than were read"
      : undefined
  );

/** What has to hold beside the project being the person's own, in the order it is judged. */
export const mergesAlone = (input: Merge): readonly Condition[] => {
  const { checks, remove_source_branch, sha, when_pipeline_succeeds } = input;
  if (sha === undefined) {
    return [
      leavesOut(
        true,
        "without sha whatever was pushed last goes in, read or not"
      ),
    ];
  }
  const read = { ...input, sha };
  return [
    leavesOut(
      when_pipeline_succeeds === true,
      "it would merge later by itself, when all this may have changed"
    ),
    leavesOut(
      remove_source_branch,
      "it deletes a branch, which GitLab does not give back"
    ),
    leavesOut(
      checks !== "passed" && checks !== "none",
      "its checks have not passed"
    ),
    isTheirs(read),
    takesOnlyTheirs(read),
    noTemplate,
    rebasesNothing,
    ...startsNothing(read),
  ];
};
