// What goes into a repository: attachments, commits made without a clone (what the Web IDE does)
// and branches. A push can start a pipeline that deploys, and the worker cannot tell when it does
// not: Auto DevOps and an execution policy need no .gitlab-ci.yml, and who else is told (webhooks,
// integrations) only a Maintainer may read. So every one asks the person first.
import { Schema } from "effect";

import { below, groupings } from "../folders.ts";
import type { Group } from "../folders.ts";
import { makesDrafts } from "../follows.ts";
import {
  closes,
  ending,
  fileOf,
  GITLAB,
  MAY_RUN,
  PUSHES,
  PUSHES_NEW,
  tells,
} from "../said.ts";
import { fitted, quoted, refSaid, whole } from "../words.ts";
import type { Say } from "../words.ts";
import { asking, AskFailure, open, otherField } from "./asking.ts";
import { Branch } from "./repos.ts";
import {
  account,
  Commit,
  FilePath,
  NamedProject,
  optional,
  PlainRef,
} from "./shapes.ts";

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

/** Said where even a few characters of each file leave no room. */
const UNSHOWN = "TEXT OF FILES NOT SHOWN";
/** What a deleted branch takes along. */
const LOST = {
  brief: "MRS FROM IT CLOSE, MRS INTO IT LOSE TARGET, STOPS ENVS",
  full: "MRs from it close, those into it lose their target, its environments stop",
};

const action = {
  action: Schema.Literals(["create", "update", "delete", "move", "chmod"]),
  base64: optional(
    Schema.Boolean,
    "content is base64, for a file that is not text."
  ),
  content: optional(
    Schema.String,
    "The file's whole new content: for create and update, and for a move that also rewrites it."
  ),
  executable: optional(Schema.Boolean, "For chmod: whether it is executable."),
  file_path: FilePath,
  previous_path: optional(FilePath, "For move: where it was."),
};
const Action = open(action);
type Change = typeof Action.Type;

/** Which fields each action needs, and which it may have; any other would do nothing. */
const TAKES = {
  chmod: { may: [], needs: ["executable"] },
  create: { may: ["base64"], needs: ["content"] },
  delete: { may: [], needs: [] },
  move: { may: ["base64", "content"], needs: ["previous_path"] },
  update: { may: ["base64"], needs: ["content"] },
} as const satisfies Record<
  Change["action"],
  {
    readonly may: readonly (keyof typeof action)[];
    readonly needs: readonly (keyof typeof action)[];
  }
>;

const wrongAction = (one: Change): string | undefined => {
  const { may, needs }: (typeof TAKES)[keyof typeof TAKES] = TAKES[one.action];
  const takes = new Set<string>(["action", "file_path", ...may, ...needs]);
  const other = Object.keys(action).find(
    (field) => !takes.has(field) && Object.hasOwn(one, field)
  );
  if (other !== undefined) {
    return `a file to ${one.action} takes no ${other}`;
  }
  const missing = needs.find((field) => !Object.hasOwn(one, field));
  if (missing !== undefined) {
    return `a file to ${one.action} needs ${missing}`;
  }
  return one.base64 !== undefined && one.content === undefined
    ? "base64 says how content is written: give content"
    : undefined;
};

/** What a commit does to a file, and what is said of it after that. */
interface FileSaid {
  readonly does: string;
  readonly what: string;
}
const fileSaid = (
  {
    action: does,
    base64,
    content,
    executable,
    file_path,
    previous_path = "",
  }: Change,
  folder: string,
  most: number,
  say: Say,
  texts: boolean
): FileSaid => {
  const file = refSaid(say, below(folder, file_path));
  if (does === "chmod") {
    return {
      does: "make",
      what: `${file} ${executable === true ? "" : "not "}executable`,
    };
  }
  if (does === "delete") {
    return { does, what: file };
  }
  const holds =
    base64 === true ? fileOf(content ?? "", most) : quoted(content ?? "", most);
  if (does === "move") {
    return {
      does,
      what: `${refSaid(say, below(folder, previous_path))} to ${file}${content === undefined ? "" : ` and REWRITE it${texts ? ` as ${holds}` : ""}`}`,
    };
  }
  return {
    does,
    what: `${file}${texts ? `${say({ brief: ":", full: " as" })} ${holds}` : ""}`,
  };
};

/** The files of a group one after the other; `isShort` says once what is done to several in a row. */
const filesSaid = (
  { files, folder }: Group<Change>,
  most: number,
  say: Say,
  { isShort, texts }: { readonly isShort: boolean; readonly texts: boolean }
) => {
  const said = files.map((file) => fileSaid(file, folder, most, say, texts));
  return said
    .map(({ does, what }, at) =>
      isShort && said[at - 1]?.does === does ? what : `${does} ${what}`
    )
    .join(", ");
};

/** Every file whole: as it is, or, where room is short, by the folders they share if that is shorter. */
const allSaid = (
  files: readonly Change[],
  most: number,
  say: Say,
  texts: boolean
) => {
  const isShort = say({ brief: "short", full: "", spare: "short" }) === "short";
  const ways = groupings(files).map((groups) => {
    const said = groups.map((group) => ({
      folder:
        group.folder === "" ? "at the top" : `in ${refSaid(say, group.folder)}`,
      what: filesSaid(group, most, say, { isShort, texts }),
    }));
    const [only] = said;
    if (said.length === 1 && only !== undefined) {
      return groups[0]?.folder === ""
        ? `: ${only.what}`
        : ` ${only.folder}: ${only.what}`;
    }
    return `: ${said.map(({ folder, what }) => `${folder}: ${what}`).join("; ")}`;
  });
  const [asIs = "", ...shared] = ways;
  let shortest = asIs;
  for (const way of isShort ? shared : []) {
    shortest = way.length < shortest.length ? way : shortest;
  }
  return shortest;
};

export const { contract: commitFiles, describe: describeCommitFiles } = asking({
  description:
    "Commits changes to files of a GitLab repository without a clone, as the Web IDE does: create, update, delete, move or chmod, in one commit on a branch, which it can start from another. The person reads every file and how it begins, so a commit of more than a few files is refused: push those with git.",
  error: AskFailure,
  id: "gitlab::repo::commit",
  input: Schema.Struct({
    account,
    actions: Schema.Array(Action).check(Schema.isMinLength(1)),
    branch: PlainRef.annotate({ description: "The branch to commit to." }),
    message: Schema.NonEmptyString.annotate({
      description:
        "The commit message. 'Closes #4' in it closes that issue once the commit is on the default branch.",
    }),
    project: NamedProject,
    start_branch: optional(
      PlainRef,
      "Make branch from this one first, when it does not exist yet."
    ),
  }),
  line: ({ account: as, actions, branch, message, project, start_branch }) => {
    const follows = [
      closes("On the default branch it", message),
      tells(message),
      start_branch === undefined && makesDrafts(message),
      start_branch === undefined ? PUSHES : PUSHES_NEW,
    ];
    return fitted(
      (most, say, { texts }) =>
        `Commit ${quoted(message, most)} to ${say({ brief: `${project}@`, full: "" })}${refSaid(say, branch)}${start_branch === undefined ? "" : ` (new, from ${refSaid(say, start_branch)})`}${say({ brief: "", full: ` of ${say(GITLAB)}${project}` })}${allSaid(actions, most, say, texts)}${ending(say, ...follows, !texts && UNSHOWN)}`,
      as
    );
  },
  output: Commit,
  wrong: ({ actions, branch, start_branch }) =>
    // GitLab makes no branch then: the commit goes to the one that is there.
    (branch === start_branch
      ? "start_branch is the branch itself: leave it out to commit to the branch as it is"
      : undefined) ??
    actions
      .map((one) => otherField(action, one) ?? wrongAction(one))
      .find((why) => why !== undefined),
});

export const { contract: createBranch, describe: describeCreateBranch } =
  asking({
    description:
      "Makes a branch of a GitLab repository from a branch, tag or commit.",
    error: AskFailure,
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
          `Delete the branch ${refSaid(say, name)} of ${say(GITLAB)}${project} for good${say({ brief: "", full: ", for everyone" })}${ending(say, LOST, MAY_RUN)}`,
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
