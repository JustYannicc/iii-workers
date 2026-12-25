// Where each kind of file lies in GitLab's API, and the file as it came: text as text, the rest as
// base64. GitLab sends many of them on to the store that keeps them, where connect follows without
// anything of the account's.
import { given, ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { downloadFile, HELD_REPORTS, NotOffered } from "./contracts.ts";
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

type Asked = typeof downloadFile.input.Type;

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
    case "export": {
      return below(placeOf(asked), "/export/download");
    }
    case "avatar": {
      return below(placeOf(asked), "/avatar");
    }
    case "job_artifacts": {
      const { path, project, ref } = asked;
      const above = below(projectAt(project), "/jobs/artifacts/{ref}", { ref });
      return path === undefined
        ? below(above, "/download")
        : below(above, "/raw/{path*}", { path });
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
  if (asked.kind === "job_report") {
    return { file_type: asked.file_type };
  }
  return asked.kind === "job_artifacts" ? { job: asked.job } : undefined;
};

/** How a zip begins in base64, an empty one too. No report is one; all of a job's artifacts are. */
const ZIP = "UEs";
const isHeld = Schema.is(Schema.Literals(HELD_REPORTS));

export const downloadFileLive = implement(downloadFile, (asked) =>
  Effect.gen(function* download() {
    const { account, kind } = asked;
    yield* note({ kind });
    if (asked.kind === "job_report" && isHeld(asked.file_type)) {
      return yield* new NotOffered({
        capability: `Downloading a job's ${asked.file_type} report`,
        reason: "it can hold secrets in clear, which never reach an agent.",
        route: "a person opens it in GitLab, among the job's artifacts.",
      });
    }
    const { base64, blanked, content_type } = yield* service
      .download({
        account,
        method: "GET",
        ...whereIs(asked),
        query: queryOf(asked),
      })
      .pipe(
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
    if (kind === "job_report" && base64.startsWith(ZIP)) {
      // An older GitLab passes over file_type and answers with everything.
      return yield* new NotOffered({
        capability: "Downloading one report of a job",
        reason: "this GitLab does not know file_type, which came with 19.4.",
        route: "take all of its artifacts with gitlab::job::artifacts.",
      });
    }
    yield* note({
      bytes: Math.floor((base64.length * 3) / 4),
      file_changed: blanked === true,
    });
    return {
      ...given({ blanked }),
      ...textOrBase64(base64),
      content_type,
    };
  })
);
