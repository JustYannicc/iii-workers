// The files GitLab hands out that no other function reads, one kind each with the fields it is found
// by: never a path of the API, so what is refused elsewhere (secure files, Terraform state, a release's
// links) has no kind here either. What a job left behind and an
// export have functions of their own (files.ts, ci.ts, below).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { closed } from "./asking.ts";
import type { Fielded } from "./asking.ts";
import { FileContent } from "./files.ts";
import { Refusal } from "./planned.ts";
import {
  account,
  ArtifactPath,
  GroupId,
  isDots,
  NumericId,
  optional,
  ProjectId,
  Ref,
} from "./shapes.ts";

/** One part of a path, as a package's name is. */
const Part = Schema.NonEmptyString.check(
  Schema.isPattern(/^[^\p{Cc}\p{Cs}/\\]+$/u),
  Schema.makeFilter((part: string) => !isDots(part) || "it names no part")
);

/** Of a project or of a group. */
const place = {
  group: optional(GroupId, "The group it belongs to; or give project."),
  project: optional(ProjectId, "The project it belongs to; or give group."),
};
interface Place {
  readonly group?: string;
  readonly project?: string;
}
const inOnePlace = <I extends Place>(input: Fielded<I>) =>
  closed(input).pipe(
    Schema.check(
      Schema.makeFilter(
        ({ group, project }: Place) =>
          (group === undefined) !== (project === undefined) ||
          "give project or group, one of them"
      )
    )
  );

const packageFile = Schema.Struct({
  account,
  file_id: NumericId.annotate({
    description:
      "The file's number: id in gitlab::api::get of /api/v4/projects/{project}/packages/{package_id}/package_files.",
  }),
  kind: Schema.Literal("package_file"),
  package_id: NumericId,
  project: ProjectId,
});

const genericPackageFile = Schema.Struct({
  account,
  kind: Schema.Literal("generic_package_file"),
  package: Part.annotate({ description: "The generic package's name." }),
  path: ArtifactPath.annotate({
    description:
      "The file's name in the package, with its folders if it has any, such as linux/engine.tar.gz.",
  }),
  project: ProjectId,
  version: Part.annotate({ description: "The package's version." }),
});

const upload = Schema.Struct({
  account,
  ...place,
  filename: Part.annotate({
    description:
      "The last part of the link as the raw Markdown has it, decoded: ü, not %C3%BC.",
  }),
  kind: Schema.Literal("upload"),
  secret: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u)).annotate({
    description:
      "The 32 characters after /uploads/ in the link a text or a comment has: /uploads/{secret}/{filename}.",
  }),
});

const uploadById = Schema.Struct({
  account,
  ...place,
  kind: Schema.Literal("upload_by_id"),
  upload_id: NumericId.annotate({
    description:
      "The upload's number in the project's or group's list of uploads, which its maintainers and owners read.",
  }),
});

const lfsFile = Schema.Struct({
  account,
  kind: Schema.Literal("lfs_file"),
  path: ArtifactPath.annotate({
    description: "The path in the repository, such as assets/intro.mp4.",
  }),
  project: ProjectId,
  ref: optional(
    Ref,
    "A branch, tag or commit; the default branch unless given."
  ),
});

const avatar = Schema.Struct({
  account,
  ...place,
  kind: Schema.Literal("avatar"),
});

/**
 * What a build left behind and a whole project's export have functions of their own, which a deployment
 * can keep from agents, or have them asked for, without closing this one. A call as it was before is
 * told where, whatever else it gives.
 */
const moved = Schema.Struct({
  kind: Schema.Literals(["export", "job_artifacts"]).annotate({
    description:
      "Not here any more, always NotOffered: call gitlab::export::download with the same project or group, and gitlab::job::latest-artifacts with the same job, path, project and ref.",
  }),
});

/** The reports GitLab hands out by type. */
const REPORTS = [
  "accessibility",
  "browser_performance",
  "cluster_image_scanning",
  "cobertura",
  "codequality",
  "container_scanning",
  "cyclonedx",
  "dependency_scanning",
  "jacoco",
  "license_scanning",
  "load_performance",
  "metrics",
  "performance",
  "requirements",
  "requirements_v2",
  "sast",
] as const;
/**
 * Those that can hold a secret in clear, each refused with why (HOLDS in the worker's file-download.ts)
 * and where a person opens it. What a scan records of its requests is in GitLab's report schema:
 * https://gitlab.com/gitlab-org/security-products/security-report-schemas (vulnerabilities[].evidence).
 */
export const HELD_REPORTS = [
  "api_fuzzing",
  "dast",
  "dotenv",
  "junit",
  "sarif",
  "secret_detection",
] as const;
const jobReport = Schema.Struct({
  account,
  file_type: Schema.Literals([...REPORTS, ...HELD_REPORTS]).annotate({
    description:
      "Which report. api_fuzzing, dast, dotenv, junit, sarif and secret_detection can hold secrets and fail with NotOffered: a person opens them in GitLab. What a test printed is in gitlab::job::log too, with masked variables replaced. performance and browser_performance are one: GitLab gives whichever there is. cobertura, cyclonedx, jacoco and metrics come packed with gzip.",
  }),
  job_id: NumericId,
  kind: Schema.Literal("job_report"),
  project: ProjectId,
});

export const downloadFile = defineFunction({
  title: "Download a file",
  description:
    "Downloads one file from GitLab, by its kind: package_file, generic_package_file, upload (a file attached to a text or a comment, by its link) or upload_by_id, lfs_file (the file itself, not its pointer), avatar, or job_report (one report of a job by its type, from GitLab 19.4). Text comes back as text; anything else as base64. A project's or group's export is gitlab::export::download. What a job left behind (its artifacts) is not here either: gitlab::job::latest-artifacts by a branch and the job's name, gitlab::job::artifact and gitlab::job::artifacts by its number.",
  error: Refusal,
  id: "gitlab::file::download",
  input: Schema.Union([
    closed(packageFile),
    closed(genericPackageFile),
    inOnePlace(upload),
    inOnePlace(uploadById),
    closed(lfsFile),
    inOnePlace(avatar),
    closed(jobReport),
    moved,
  ]),
  output: FileContent,
  readOnly: true,
});

export const downloadExport = defineFunction({
  title: "Download an export",
  description:
    "Downloads the finished export of a GitLab project or group: the whole of it as one archive, base64 bytes. A project's has its repository and wiki, uploads, LFS files and snippets, its issues and merge requests with every comment, its members, pipelines and the vulnerabilities found in it, with people's names and addresses: public ones, those invited to the project and those of its commits. A group's has its members, epics, wiki and subgroups, not its projects. CI/CD variables, job logs and artifacts are not in it. 404 when there is none: this starts none, a person does in GitLab.",
  error: Refusal,
  id: "gitlab::export::download",
  input: inOnePlace(Schema.Struct({ account, ...place })),
  output: FileContent,
  readOnly: true,
});
