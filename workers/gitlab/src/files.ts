// Files in and out through connect's bytes: an attachment goes up as one multipart/form-data
// body built here, and archives come down as base64. An answer larger than connect hands on is
// NotOffered, naming the setting that lets it through.
import { randomBytes } from "node:crypto";

import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  Branch,
  Commit,
  commitFiles,
  createBranch,
  createUpload,
  deleteBranch,
  downloadArtifacts,
  downloadRepo,
} from "./contracts.ts";
import { below, projectAt, tooLarge, write } from "./requests.ts";
import type { At } from "./requests.ts";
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

export const createUploadLive = implement(
  createUpload,
  ({ account, base64, content_type, filename, project }) =>
    note({ bytes: Math.floor((base64.length * 3) / 4), project }).pipe(
      Effect.andThen(
        service.send({
          account,
          bytes: formWith(filename, content_type, base64),
          method: "POST",
          ...below(projectAt(project), "/uploads"),
        })
      ),
      service.as(Uploaded)
    )
);

export const commitFilesLive = implement(
  commitFiles,
  ({ account, actions, branch, message, project, start_branch }) =>
    note({ branch, files: actions.length, project }).pipe(
      Effect.andThen(
        write(
          account,
          "POST",
          below(projectAt(project), "/repository/commits"),
          Commit,
          {
            actions: actions.map(({ base64, executable, ...action }) =>
              given({
                ...action,
                encoding: base64 === true ? "base64" : undefined,
                execute_filemode: executable,
              })
            ),
            branch,
            commit_message: message,
            start_branch,
          }
        )
      ),
      Effect.tap(({ id }) => note({ commit: id }))
    )
);

export const createBranchLive = implement(
  createBranch,
  ({ account, name, project, ref }) =>
    note({ branch: name, project, ref }).pipe(
      Effect.andThen(
        write(
          account,
          "POST",
          below(projectAt(project), "/repository/branches"),
          Branch,
          {
            branch: name,
            ref,
          }
        )
      )
    )
);

export const deleteBranchLive = implement(
  deleteBranch,
  ({ account, name, project }) =>
    note({ branch: name, project }).pipe(
      Effect.andThen(
        service.send({
          account,
          method: "DELETE",
          ...below(projectAt(project), "/repository/branches/{name}", { name }),
        })
      ),
      Effect.as({ deleted: true })
    )
);

/** A download, or NotOffered naming the setting when it is larger than connect hands on. */
const download = (
  capability: string,
  account: string | undefined,
  where: At,
  query = {}
) =>
  service.download({ account, method: "GET", ...where, query }).pipe(
    Effect.tap(({ base64 }) =>
      note({ bytes: Math.floor((base64.length * 3) / 4) })
    ),
    tooLarge(capability)
  );

export const downloadRepoLive = implement(
  downloadRepo,
  ({ account, format, path, project, ref }) =>
    note({ project, ref }).pipe(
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
          below(projectAt(project), "/jobs/{job_id}/artifacts", { job_id })
        )
      )
    )
);
