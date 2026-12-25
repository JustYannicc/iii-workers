// What goes into a repository besides a commit (commit.ts): attachments and branches. A push can start
// a pipeline that deploys, and the worker cannot tell when it does not: Auto DevOps and an execution
// policy need no .gitlab-ci.yml, and who else is told (webhooks, integrations) only a Maintainer may
// read. So an upload and a deletion ask the person first, and a new branch is two functions: one for
// the person's own projects, one that asks (split).
import { Schema } from "effect";

import { LOST } from "../phrases.ts";
import { ending, fileOf, GITLAB, MAY_RUN, PUSHES_NEW } from "../said.ts";
import { fitted, refSaid, whole } from "../words.ts";
import { asking, AskFailure, split } from "./asking.ts";
import { Branch } from "./repos.ts";
import { account, NamedProject, PlainRef } from "./shapes.ts";

const Base64 = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/u));

export const { contract: createUpload, describe: describeCreateUpload } =
  asking({
    description:
      "Attaches a file to a GitLab project, as dropping it on an issue or comment does, and returns the Markdown that shows it. Put that Markdown in an issue, merge request or comment.",
    error: AskFailure,
    id: "gitlab::upload::create",
    input: Schema.Struct({
      account,
      base64: Base64.annotate({ description: "The file's bytes, base64." }),
      can_open: Schema.Literals([
        "anyone_with_its_address",
        "whoever_sees_the_project",
      ]).annotate({
        description:
          "Who can open the file, a confidential issue's too: anyone_with_its_address when the project is public (visibility of gitlab::repo::view), or when it opens media files without signing in. The person reads it when approving, and nothing is uploaded when it is otherwise.",
      }),
      content_type: Schema.String.check(
        Schema.isPattern(/^[\w.+-]+\/[\w.+-]+(?:\s*;\s*[\w.-]+=[\w.-]+)*$/u)
      ).annotate({
        description: "Such as image/png or application/pdf.",
      }),
      filename: Schema.NonEmptyString.check(
        Schema.isPattern(/^[^/\\\p{Cc}"]+$/u)
      ).annotate({ description: "The file's name, without folders." }),
      project: NamedProject,
    }),
    line: ({
      account: as,
      base64,
      can_open,
      content_type,
      filename,
      project,
    }) =>
      fitted(
        (most) =>
          `Upload the file ${whole(filename)} (${content_type}, ${fileOf(base64, most)}) to GitLab ${project}: ${can_open === "anyone_with_its_address" ? "ANYONE who has its address can open it" : "everyone who sees the project can open it"}`,
        as
      ),
    output: Schema.Struct({
      alt: Schema.String,
      full_path: Schema.String,
      markdown: Schema.String,
      url: Schema.String,
    }),
  });

export const {
  contract: createBranchAny,
  describe: describeCreateBranchAny,
  own: createBranch,
} = split({
  when: "the setting gitlabsWithoutInstanceVariables names this GitLab, the project has no CI/CD variables, no pipeline schedule runs on the branch, and no open merge request is set to merge by itself",
  description:
    "Makes a branch of a GitLab repository from a branch, tag or commit.",
  id: "gitlab::branch::create",
  input: Schema.Struct({
    account,
    name: PlainRef.annotate({ description: "The new branch's name." }),
    project: NamedProject,
    ref: PlainRef.annotate({ description: "Where it starts." }),
  }),
  line: ({ account: as, name, project, ref }) =>
    fitted(
      (_, say) =>
        `Make the branch ${refSaid(say, name)} of ${say(GITLAB)}${project} from ${refSaid(say, ref)}${ending(say, PUSHES_NEW)}`,
      as
    ),
  output: Branch,
});

export const { contract: deleteBranch, describe: describeDeleteBranch } =
  asking({
    description:
      "Deletes a branch of a GitLab repository for good. A protected or default branch refuses.",
    error: AskFailure,
    id: "gitlab::branch::delete",
    input: Schema.Struct({ account, name: PlainRef, project: NamedProject }),
    line: ({ account: as, name, project }) =>
      fitted(
        (_, say) =>
          `Delete the branch ${refSaid(say, name)} of ${say(GITLAB)}${project} for good${ending(say, LOST, MAY_RUN)}`,
        as
      ),
    output: Schema.Struct({
      deleted: Schema.Boolean,
      last_commit: Schema.String.annotate({
        description:
          "The commit it ended at: gitlab::branch::create makes it again from this while GitLab still has it.",
      }),
    }),
  });
