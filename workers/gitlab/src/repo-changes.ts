// What goes into a repository. A commit and a new branch are two functions each: one looks first
// and runs only where nothing of somebody else's is in reach (own.ts), the other once the person
// approved exactly this call, as an upload and a deletion always do. An attachment goes up as one
// multipart/form-data body built here.
import { randomBytes } from "node:crypto";

import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  Branch,
  Commit,
  commitFiles,
  commitFilesAny,
  createBranch,
  createBranchAny,
  createUpload,
  deleteBranch,
  Project,
} from "./contracts.ts";
import { noFolder, refusesFolders } from "./folders-there.ts";
import { heldTo } from "./held.ts";
import { branchAt, pushStartsNothing } from "./no-pipeline.ts";
import { besideDefault, inOwn, namesNobody, noPipelineFile } from "./own.ts";
import { below, get, projectAt, write } from "./requests.ts";
import { note, service } from "./service.ts";

/** One multipart/form-data body with the file as its `file` part, as GitLab's uploads take it. */
const formWith = (filename: string, contentType: string, base64: string) => {
  const boundary = `----gitlab${randomBytes(12).toString("hex")}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    base64: Buffer.concat([head, Buffer.from(base64, "base64"), tail]).toString(
      "base64"
    ),
    content_type: `multipart/form-data; boundary=${boundary}`,
  };
};

const Uploaded = Schema.Struct({
  alt: Schema.String,
  full_path: Schema.String,
  markdown: Schema.String,
  url: Schema.String,
});

/** Who can open a file uploaded to a project; anyone, when GitLab does not say it checks. */
const openTo = ({
  enforce_auth_checks_on_uploads,
  visibility,
}: typeof Project.Type) =>
  (visibility === "private" || visibility === "internal") &&
  enforce_auth_checks_on_uploads === true
    ? "whoever_sees_the_project"
    : "anyone_with_its_address";

export const createUploadLive = implement(
  createUpload,
  ({ account, base64, can_open, content_type, filename, project }) =>
    Effect.gen(function* upload() {
      yield* requirePersonApproval(createUpload);
      yield* note({ bytes: Math.floor((base64.length * 3) / 4), project });
      const where = projectAt(project);
      yield* heldTo(
        "project",
        openTo(yield* get(account, where, Project)) === can_open,
        "other_audience"
      );
      return yield* service
        .send({
          account,
          bytes: formWith(filename, content_type, base64),
          method: "POST",
          ...below(where, "/uploads"),
        })
        .pipe(service.as(Uploaded));
    })
);

const committing = ({
  account,
  actions,
  branch,
  message,
  project,
  start_branch,
}: typeof commitFiles.input.Type) =>
  Effect.gen(function* commit() {
    yield* note({ files: actions.length, project });
    const made = yield* write(
      account,
      "POST",
      below(projectAt(project), "/repository/commits"),
      Commit,
      {
        actions: actions.map(({ base64, executable, ...action }) =>
          given({
            action: action.action,
            content: action.content,
            file_path: action.file_path,
            previous_path: action.previous_path,
            encoding: base64 === true ? "base64" : undefined,
            execute_filemode: executable,
          })
        ),
        branch,
        commit_message: message,
        start_branch,
      }
    );
    yield* note({ commit: made.id });
    return made;
  });

export const commitFilesLive = implement(commitFiles, (input) =>
  inOwn(
    commitFilesAny,
    input,
    besideDefault(input.branch),
    ...pushStartsNothing(
      input.branch,
      branchAt(input.start_branch ?? input.branch)
    ),
    noPipelineFile(input.actions),
    noFolder(input),
    namesNobody([input.message])
  ).pipe(Effect.flatMap(committing))
);
export const commitFilesAnyLive = implement(commitFilesAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(commitFilesAny);
    yield* refusesFolders(input.account, input.project, input);
    return yield* committing(input);
  })
);

const branchesOf = (project: string) =>
  below(projectAt(project), "/repository/branches");

const branching = ({
  account,
  name,
  project,
  ref,
}: typeof createBranch.input.Type) =>
  Effect.gen(function* create() {
    yield* note({ project });
    return yield* write(account, "POST", branchesOf(project), Branch, {
      branch: name,
      ref,
    });
  });

export const createBranchLive = implement(createBranch, (input) =>
  inOwn(
    createBranchAny,
    input,
    // Where it starts: a branch, a tag or a commit, as GitLab reads it for the new branch too.
    ...pushStartsNothing(input.name, input.ref)
  ).pipe(Effect.flatMap(branching))
);
export const createBranchAnyLive = implement(createBranchAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(createBranchAny);
    return yield* branching(input);
  })
);

export const deleteBranchLive = implement(
  deleteBranch,
  ({ account, name, project }) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deleteBranch);
      yield* note({ project });
      const at = below(branchesOf(project), "/{name}", { name });
      // GitLab has no undo: where it ended is what makes it again.
      const { commit } = yield* get(account, at, Branch);
      yield* service.send({ account, method: "DELETE", ...at });
      return { deleted: true, last_commit: commit.id };
    })
);
