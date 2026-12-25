// The files GitLab hands out that no other function reads, one kind each with the fields it is found
// by: never a path of the API, so what is refused elsewhere (secure files, Terraform state, a release's
// links) has no kind here either.
import { blanked } from "connect/service-contract";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { closed } from "./asking.ts";
import type { Fielded } from "./asking.ts";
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

const finishedExport = Schema.Struct({
  account,
  ...place,
  kind: Schema.Literal("export"),
});

const avatar = Schema.Struct({
  account,
  ...place,
  kind: Schema.Literal("avatar"),
});

const jobArtifacts = Schema.Struct({
  account,
  job: Schema.NonEmptyString.annotate({ description: "The job's name." }),
  kind: Schema.Literal("job_artifacts"),
  path: Schema.optionalKey(
    ArtifactPath.annotate({
      description:
        "One file inside the artifacts, such as coverage/index.html; all of them as one zip unless given.",
    })
  ),
  project: ProjectId,
  ref: Ref.annotate({
    description:
      "The branch or tag, not a commit: its latest pipeline that passed is taken.",
  }),
});

/** The reports GitLab hands out by type. */
const REPORTS = [
  "accessibility",
  "api_fuzzing",
  "browser_performance",
  "cluster_image_scanning",
  "cobertura",
  "codequality",
  "container_scanning",
  "cyclonedx",
  "dast",
  "dependency_scanning",
  "jacoco",
  "junit",
  "license_scanning",
  "load_performance",
  "metrics",
  "performance",
  "requirements",
  "requirements_v2",
  "sast",
] as const;
/**
 * Those that can hold a secret in clear: dotenv has a job's variables, secret_detection the secrets it
 * found, and sarif what any scanner found, one for secrets too. Each is refused, naming where a person
 * opens it.
 */
export const HELD_REPORTS = ["dotenv", "sarif", "secret_detection"] as const;
const jobReport = Schema.Struct({
  account,
  file_type: Schema.Literals([...REPORTS, ...HELD_REPORTS]).annotate({
    description:
      "Which report. dotenv, sarif and secret_detection can hold secrets and fail with NotOffered: a person opens them in GitLab. performance and browser_performance are one: GitLab gives whichever there is. cobertura, cyclonedx, jacoco, junit and metrics come packed with gzip.",
  }),
  job_id: NumericId,
  kind: Schema.Literal("job_report"),
  project: ProjectId,
});

export const downloadFile = defineFunction({
  description:
    "Downloads one file from GitLab, by its kind: package_file, generic_package_file, upload (a file attached to a text or a comment, by its link) or upload_by_id, lfs_file (the file itself, not its pointer), export (the one of a project or group that is finished; 404 without one, and this starts none), avatar, job_artifacts of the latest pipeline that passed on a branch, or job_report (one report of a job by its type, from GitLab 19.4). An export holds people's names and addresses too: public ones, those invited to the project and those of its commits. Text comes back as text; anything else as base64. By a job's number: gitlab::job::artifact and gitlab::job::artifacts.",
  error: Refusal,
  id: "gitlab::file::download",
  input: Schema.Union([
    closed(packageFile),
    closed(genericPackageFile),
    inOnePlace(upload),
    inOnePlace(uploadById),
    closed(lfsFile),
    inOnePlace(finishedExport),
    inOnePlace(avatar),
    closed(jobArtifacts),
    closed(jobReport),
  ]),
  output: Schema.Struct({
    blanked,
    content: Schema.String,
    content_type: Schema.NullOr(Schema.String),
    encoding: Schema.Literals(["text", "base64"]),
  }),
  readOnly: true,
});
