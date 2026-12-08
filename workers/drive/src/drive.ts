/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What every handler shares: the parts of Drive's answers this worker reads, the request that
// lists files, and Drive's search language.
import { Schema } from "effect";

import type { File } from "./contracts.ts";
import { ID } from "./links.ts";
import { service } from "./service.ts";

export const SHORTCUT = "application/vnd.google-apps.shortcut";

const FIELDS = "id,name,mimeType,modifiedTime,webViewLink";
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
