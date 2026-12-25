// Archives come down through connect's bytes, as base64. An answer larger than connect hands on is
// NotOffered, naming the setting that lets it through.
import { Effect } from "effect";
import { implement } from "iii-effect";

import { downloadArtifacts, downloadRepo } from "./contracts.ts";
import { jobAt } from "./held.ts";
import { below, projectAt, tooLarge } from "./requests.ts";
import type { At } from "./requests.ts";
import { note, service } from "./service.ts";

/** A download, or NotOffered naming the setting when it is larger than connect hands on. */
const download = (
  capability: string,
  account: string | undefined,
  where: At,
  query = {}
) =>
  service.download({ account, method: "GET", ...where, query }).pipe(
    Effect.tap(({ base64, blanked }) =>
      note({
        bytes: Math.floor((base64.length * 3) / 4),
        file_changed: blanked === true,
      })
    ),
    tooLarge(capability)
  );

export const downloadRepoLive = implement(
  downloadRepo,
  ({ account, format, path, project, ref }) =>
    note({ project }).pipe(
      Effect.andThen(
        download(
          "Downloading a repository this large",
          account,
          below(projectAt(project), "/repository/archive.{format}", {
            format: format ?? "zip",
          }),
          { path, sha: ref }
        )
      )
    )
);

export const downloadArtifactsLive = implement(
  downloadArtifacts,
  ({ account, job_id, project }) =>
    note({ job_id, project }).pipe(
      Effect.andThen(
        download(
          "Downloading artifacts this large",
          account,
          below(jobAt(project, job_id), "/artifacts")
        )
      )
    )
);
