/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What every handler shares: the parts of Drive's answers this worker reads, the request that
// lists files, and Drive's search language.
import { Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";
import type { ServiceCall } from "signalbox-connect/service";

import type { File, FileDetails } from "./contracts.ts";
import { ID } from "./links.ts";
import { service } from "./service.ts";

/** One request through connect, its answer decoded with `schema`. */
export const ask = <A>(
  schema: Schema.Codec<A, unknown>,
  request: ServiceCall
) => service.send(request).pipe(service.as(schema));

/** Put ids and counts on the invocation's wide event; never names, words or addresses. */
export const note = (fields: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* noted() {
    const log = yield* EvlogLogger;
    log.set(fields);
  });

/** A path under Drive's API, each part passed through encodeURIComponent. */
export const at = (...parts: readonly string[]) =>
  `/drive/v3/${parts.map((part) => encodeURIComponent(part)).join("/")}`;

// https://developers.google.com/workspace/drive/api/reference/rest/v3/User
export const User = Schema.Struct({
  displayName: Schema.optionalKey(Schema.String),
  emailAddress: Schema.optionalKey(Schema.String),
  me: Schema.optionalKey(Schema.Boolean),
});

export const person = (user: typeof User.Type) => ({
  email: user.emailAddress ?? null,
  me: user.me ?? false,
  name: user.displayName ?? null,
});

export const SHORTCUT = "application/vnd.google-apps.shortcut";

export const FIELDS = "id,name,mimeType,modifiedTime,webViewLink";
/** One file's fields, with where a shortcut points. */
export const FILE_FIELDS = `${FIELDS},shortcutDetails(targetId)`;

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files#File
// Ids go into a path, so even Drive's own are held to the pattern.
const DriveId = Schema.String.check(Schema.isPattern(ID));
export const DriveFile = Schema.Struct({
  id: DriveId,
  mimeType: Schema.String,
  modifiedTime: Schema.String,
  name: Schema.String,
  shortcutDetails: Schema.optionalKey(
    Schema.Struct({ targetId: Schema.optionalKey(DriveId) })
  ),
  webViewLink: Schema.optionalKey(Schema.String),
});
export type DriveFile = typeof DriveFile.Type;

/** A file's fields with where it is and its star and trash. */
export const DETAIL_FIELDS = `${FIELDS},parents,starred,trashed,description,driveId`;

export const DriveFileDetails = Schema.Struct({
  ...DriveFile.fields,
  description: Schema.optionalKey(Schema.String),
  driveId: Schema.optionalKey(Schema.String),
  parents: Schema.optionalKey(Schema.Array(Schema.String)),
  starred: Schema.optionalKey(Schema.Boolean),
  trashed: Schema.optionalKey(Schema.Boolean),
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list#response-body
export const FileList = Schema.Struct({
  files: Schema.Array(DriveFile),
  // With corpora=allDrives, true when some shared drives could not be searched.
  incompleteSearch: Schema.optionalKey(Schema.Boolean),
  nextPageToken: Schema.optionalKey(Schema.String),
});

export const shaped = (file: DriveFile): File => ({
  id: file.id,
  mime_type: file.mimeType,
  modified_at: file.modifiedTime,
  name: file.name,
  web_link: file.webViewLink ?? null,
});

export const detailed = (file: typeof DriveFileDetails.Type): FileDetails => ({
  ...shaped(file),
  description: file.description ?? null,
  drive_id: file.driveId ?? null,
  parents: file.parents ?? [],
  starred: file.starred ?? false,
  trashed: file.trashed ?? false,
});

export const path = (id: string) => `/drive/v3/files/${encodeURIComponent(id)}`;

/** A value for Drive's search language, in single quotes, with ' and \ escaped. */
export const quoted = (value: string) =>
  `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

/**
 * Drive refuses to sort a search with a fullText term ("Sorting is not supported for queries
 * with fullText terms"; https://developers.google.com/workspace/drive/api/guides/handle-errors)
 * and answers it by relevance, so such a search is sent without an order.
 */
const sortable = (q: string | undefined) =>
  q === undefined ||
  // A value in quotes, such as name contains 'fullText notes', is not a term.
  !/\bfullText\b/u.test(q.replaceAll(/'(?:[^'\\]|\\.)*'/gu, "''"));

/** One page of files matching `q`, in My Drive and every shared drive the account can see. */
export const listPage = (
  account: string | undefined,
  page: { q?: string | undefined; size: number; token?: string | undefined }
) =>
  service
    .send({
      account,
      method: "GET",
      path: "/drive/v3/files",
      // https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
      query: {
        corpora: "allDrives",
        fields: `nextPageToken,incompleteSearch,files(${FIELDS})`,
        includeItemsFromAllDrives: true,
        orderBy: sortable(page.q) ? "modifiedTime desc" : undefined,
        pageSize: page.size,
        pageToken: page.token,
        q: page.q,
        supportsAllDrives: true,
      },
    })
    .pipe(service.as(FileList));
