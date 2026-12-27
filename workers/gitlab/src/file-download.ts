// Where each kind of file lies in GitLab's API, and the file as it came: text as text, the rest as
// base64. GitLab sends many of them on to the store that keeps them, where connect follows without
// anything of the account's.
import { given, ServiceRefused } from "connect/service";
import type { ServiceCall } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  downloadExport,
  downloadFile,
  HELD_REPORTS,
  latestArtifacts,
  NotOffered,
} from "./contracts.ts";
import { jobAt } from "./held.ts";
import {
  below,
  groupAt,
  projectAt,
  textOrBase64,
  tooLarge,
} from "./requests.ts";
import type { At } from "./requests.ts";
import { note, service } from "./service.ts";

/** The kinds that have a function of their own now, and what a call of one is told. */
const MOVED = {
  export: {
    capability: "Downloading an export here",
    reason:
      "it is a whole project or group with everything people wrote in it, so it has a function of its own.",
    route: "call gitlab::export::download with the same project or group.",
  },
  job_artifacts: {
    capability: "Downloading a job's artifacts here",
    reason:
      "a build can leave anything behind, a file of secrets too, so they have a function of their own.",
    route:
      "call gitlab::job::latest-artifacts with the same job, path, project and ref.",
  },
} as const;
type Given = typeof downloadFile.input.Type;
type Gone = Extract<Given, { readonly kind: keyof typeof MOVED }>;
type Asked = Exclude<Given, Gone>;
const isGone = (wanted: Given): wanted is Gone =>
  Object.hasOwn(MOVED, wanted.kind);

/** The project's or the group's own place: the contract lets one of them through. */
const placeOf = ({
  group,
  project,
}: {
  readonly group?: string;
  readonly project?: string;
}) => (group === undefined ? projectAt(project ?? "") : groupAt(group));

const whereIs = (asked: Asked): At => {
  switch (asked.kind) {
    case "package_file": {
      const { file_id, package_id, project } = asked;
      return below(
        projectAt(project),
        "/packages/{package_id}/package_files/{file_id}/download",
        { file_id, package_id }
      );
    }
    case "generic_package_file": {
      const { package: name, path, project, version } = asked;
      return below(
        projectAt(project),
        "/packages/generic/{name}/{version}/{path*}",
        { name, path, version }
      );
    }
    case "upload": {
      const { filename, secret } = asked;
      return below(placeOf(asked), "/uploads/{secret}/{filename}", {
        filename,
        secret,
      });
    }
    case "upload_by_id": {
      const { upload_id } = asked;
      return below(placeOf(asked), "/uploads/{upload_id}", { upload_id });
    }
    case "lfs_file": {
      const { path, project } = asked;
      return below(projectAt(project), "/repository/files/{path}/raw", {
        path,
      });
    }
    case "avatar": {
      return below(placeOf(asked), "/avatar");
    }
    case "job_report": {
      const { job_id, project } = asked;
      return below(jobAt(project, job_id), "/artifacts");
    }
    default: {
      throw new Error("a kind the contract does not take");
    }
  }
};

/** What is asked beside the path. */
const queryOf = (asked: Asked) => {
  if (asked.kind === "lfs_file") {
    return { lfs: true, ref: asked.ref };
  }
  return asked.kind === "job_report"
    ? { file_type: asked.file_type }
    : undefined;
};

/** The file at a place, as it came. */
const fileAt = (
  account: string | undefined,
  where: At,
  query?: ServiceCall["query"]
) =>
  service.download({ account, method: "GET", ...where, query }).pipe(
    tooLarge("Downloading a file this large"),
    Effect.mapError((failure) =>
      failure instanceof ServiceRefused &&
      failure.status >= 300 &&
      failure.status < 400
        ? new NotOffered({
            capability: "Downloading this file",
            reason:
              "GitLab sends it on too often, or to an address connect does not go to, such as a store without HTTPS.",
            route: "open it in GitLab.",
          })
        : failure
    )
  );

/** The answer: text as text, the rest as base64, and what of it goes on the wide event. */
const handedOn = Effect.fnUntraced(function* handedOn({
  base64,
  blanked,
  content_type,
}: Effect.Success<ReturnType<typeof fileAt>>) {
  yield* note({
    bytes: Math.floor((base64.length * 3) / 4),
    file_changed: blanked === true,
  });
  return { ...given({ blanked }), ...textOrBase64(base64), content_type };
});

/** How a zip begins in base64, an empty one too. No report is one; all of a job's artifacts are. */
const ZIP = "UEs";
const isHeld = Schema.is(Schema.Literals(HELD_REPORTS));
/** What in each of them can be a secret. */
const HOLDS: Readonly<Record<(typeof HELD_REPORTS)[number], string>> = {
  api_fuzzing:
    "it records the scan's requests and answers, with their headers and bodies",
  dast: "it records the scan's requests and answers, with their headers and bodies",
  dotenv: "it has the job's variables",
  junit:
    "it has what the tests printed, where a masked variable stands in clear, while the job's log replaces it",
  sarif: "it has what any scanner found, one for secrets too",
  secret_detection: "it has the secrets that were found",
};

export const downloadFileLive = implement(downloadFile, (asked) =>
  Effect.gen(function* download() {
    const { kind } = asked;
    yield* note({ kind });
    if (isGone(asked)) {
      return yield* new NotOffered(MOVED[asked.kind]);
    }
    if (asked.kind === "job_report" && isHeld(asked.file_type)) {
      return yield* new NotOffered({
        capability: `Downloading a job's ${asked.file_type} report`,
        reason: `${HOLDS[asked.file_type]}, and a secret never reaches an agent.`,
        route:
          asked.file_type === "junit"
            ? "gitlab::job::log has what the tests printed; for the report itself a person opens it in GitLab, among the job's artifacts."
            : "a person opens it in GitLab, among the job's artifacts.",
      });
    }
    const file = yield* fileAt(asked.account, whereIs(asked), queryOf(asked));
    if (kind === "job_report" && file.base64.startsWith(ZIP)) {
      // An older GitLab passes over file_type and answers with everything.
      return yield* new NotOffered({
        capability: "Downloading one report of a job",
        reason: "this GitLab does not know file_type, which came with 19.4.",
        route: "take all of its artifacts with gitlab::job::artifacts.",
      });
    }
    return yield* handedOn(file);
  })
);

export const latestArtifactsLive = implement(
  latestArtifacts,
  ({ account, job, path, project, ref }) => {
    const above = below(projectAt(project), "/jobs/artifacts/{ref}", { ref });
    const where =
      path === undefined
        ? below(above, "/download")
        : below(above, "/raw/{path*}", { path });
    return note({ project }).pipe(
      Effect.andThen(fileAt(account, where, { job })),
      Effect.flatMap(handedOn)
    );
  }
);

export const downloadExportLive = implement(
  downloadExport,
  ({ account, ...asked }) =>
    fileAt(account, below(placeOf(asked), "/export/download")).pipe(
      Effect.flatMap(handedOn)
    )
);
