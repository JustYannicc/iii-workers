// Where each kind of file lies in GitLab's API, and the file as it came: text as text, the rest as
// base64. GitLab sends many of them on to the store that keeps them, where connect follows without
// anything of the account's.
import { ServiceRefused } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";

import { downloadFile, NotOffered } from "./contracts.ts";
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
  return asked.kind === "job_artifacts" ? { job: asked.job } : undefined;
};

export const downloadFileLive = implement(downloadFile, (asked) =>
  Effect.gen(function* download() {
    const { account, kind } = asked;
    yield* note({ kind });
    const { base64, content_type } = yield* service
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
                  "GitLab sends it on to an address connect does not go to, such as a store without HTTPS.",
                route: "open it in GitLab.",
              })
            : failure
        )
      );
    yield* note({ bytes: Math.floor((base64.length * 3) / 4) });
    return { ...textOrBase64(base64), content_type };
  })
);
