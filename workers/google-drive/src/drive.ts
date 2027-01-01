/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What every handler shares: the parts of Drive's answers this worker reads, the request that
// lists files, and Drive's search language.
import { ServiceRefused } from "connect/service";
import type { ServiceCall } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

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

/** Where a request goes: a path template under Drive's API, and the values connect fills it in with. */
export interface At {
  readonly path: string;
  readonly params?: Readonly<Record<string, string | undefined>> | undefined;
}

/** A path under Drive's API: `template` with `{name}` where each value of `params` goes. */
export const at = (
  template: string,
  params?: Readonly<Record<string, string | undefined>>
): At => ({ params, path: `/drive/v3/${template}` });

/** What lies below `above`: `rest` a template, its values in `params`. */
export const below = (
  above: At,
  rest: string,
  params: Readonly<Record<string, string | undefined>> = {}
): At => ({
  params: { ...above.params, ...params },
  path: `${above.path}${rest}`,
});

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
export const FOLDER = "application/vnd.google-apps.folder";
export const FORM = "application/vnd.google-apps.form";
export const SPREADSHEET = "application/vnd.google-apps.spreadsheet";

/** A refusal of this worker's own, before anything was done. */
export const refuse = (status: number, reason: string) =>
  new ServiceRefused({
    reason: `${reason}, and nothing was done`,
    service: "Google Drive",
    status,
  });

/** The types Drive converts a file to. */
export const CONVERT = {
  document: "application/vnd.google-apps.document",
  presentation: "application/vnd.google-apps.presentation",
  spreadsheet: SPREADSHEET,
} as const;

/**
 * An organisation can have new files start visible to all of it. A new file is made for the person
 * alone, whatever that default.
 * https://developers.google.com/workspace/drive/api/reference/rest/v3/files/create#query-parameters
 */
export const ONLY_MINE = { ignoreDefaultVisibility: true };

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
export const DETAIL_FIELDS = `${FIELDS},parents,starred,trashed,description,driveId,createdTime,viewedByMeTime,size,ownedByMe,shared,folderColorRgb,writersCanShare,copyRequiresWriterPermission,contentRestrictions(readOnly),shortcutDetails(targetId)`;

export const DriveFileDetails = Schema.Struct({
  ...DriveFile.fields,
  contentRestrictions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ readOnly: Schema.optionalKey(Schema.Boolean) })
    )
  ),
  copyRequiresWriterPermission: Schema.optionalKey(Schema.Boolean),
  createdTime: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  driveId: Schema.optionalKey(Schema.String),
  folderColorRgb: Schema.optionalKey(Schema.String),
  ownedByMe: Schema.optionalKey(Schema.Boolean),
  parents: Schema.optionalKey(Schema.Array(Schema.String)),
  shared: Schema.optionalKey(Schema.Boolean),
  size: Schema.optionalKey(Schema.String),
  starred: Schema.optionalKey(Schema.Boolean),
  trashed: Schema.optionalKey(Schema.Boolean),
  viewedByMeTime: Schema.optionalKey(Schema.String),
  writersCanShare: Schema.optionalKey(Schema.Boolean),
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
  created_at: file.createdTime ?? null,
  description: file.description ?? null,
  drive_id: file.driveId ?? null,
  // Drive gives writersCanShare only outside shared drives.
  editors_can_share:
    file.writersCanShare ?? (file.driveId === undefined ? true : null),
  folder_color: file.folderColorRgb ?? null,
  locked: (file.contentRestrictions ?? []).some(
    (each) => each.readOnly === true
  ),
  owned_by_me: file.ownedByMe ?? false,
  parents: file.parents ?? [],
  shared: file.shared ?? false,
  shortcut_to: file.shortcutDetails?.targetId ?? null,
  size: file.size ?? null,
  starred: file.starred ?? false,
  trashed: file.trashed ?? false,
  viewed_at: file.viewedByMeTime ?? null,
  viewers_can_copy: !(file.copyRequiresWriterPermission ?? false),
});

/** A file, by its id. */
export const fileAt = (id: string): At => at("files/{id}", { id });

/**
 * Fails when a folder is shared, is in a shared drive, or Drive does not say: what is put there goes
 * to everyone it is shared with.
 * https://developers.google.com/workspace/drive/api/reference/rest/v3/files#File.FIELDS.shared
 */
export const notShared = (
  account: string | undefined,
  id: string,
  instead: string
) =>
  Effect.gen(function* own() {
    const folder = yield* ask(
      Schema.Struct({
        driveId: Schema.optionalKey(Schema.String),
        mimeType: Schema.String,
        shared: Schema.optionalKey(Schema.Boolean),
      }),
      {
        account,
        method: "GET",
        ...fileAt(id),
        query: { fields: "driveId,mimeType,shared", supportsAllDrives: true },
      }
    );
    // What Drive says of a shortcut is of the shortcut, not of the folder it points to.
    if (folder.mimeType !== FOLDER) {
      return yield* new ServiceRefused({
        reason: "that is not a folder, and nothing was done",
        service: "Google Drive",
        status: 400,
      });
    }
    if (folder.driveId !== undefined || folder.shared !== false) {
      return yield* new ServiceRefused({
        reason: `the folder is shared, or Drive does not say, so others would get the file, and nothing was done: ${instead}`,
        service: "Google Drive",
        status: 403,
      });
    }
  });

/** The way into a shared folder for what an upload or a copy makes. */
export const COPY_THERE =
  "put it in a folder that is not shared (root is My Drive), then copy it here with google-drive::files::copy-any, which needs the person's approval";

/** A value for Drive's search language, in single quotes, with ' and \ escaped. */
export const quoted = (value: string) =>
  `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

/**
 * Drive refuses to sort a search with a fullText term ("Sorting is not supported for queries
 * with fullText terms"; https://developers.google.com/workspace/drive/api/guides/handle-errors)
 * and answers it by relevance, so such a search is sent without an order.
 */
export const sortable = (q: string | undefined) =>
  q === undefined ||
  // A value in quotes, such as name contains 'fullText notes', is not a term.
  !/\bfullText\b/u.test(q.replaceAll(/'(?:[^'\\]|\\.)*'/gu, "''"));

export interface Page {
  readonly q?: string | undefined;
  readonly size: number;
  readonly token?: string | undefined;
  readonly order?: string | undefined;
}

/** One page of files matching `q`, in My Drive and every shared drive the account can see. */
export const listPage = (account: string | undefined, page: Page) =>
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
        orderBy: sortable(page.q)
          ? (page.order ?? "modifiedTime desc")
          : undefined,
        pageSize: page.size,
        pageToken: page.token,
        q: page.q,
        supportsAllDrives: true,
      },
    })
    .pipe(service.as(FileList));

/** Drive's sort keys for each order a person picks in Drive. */
export const ORDERS = {
  created: "createdTime desc",
  largest: "quotaBytesUsed desc",
  modified: "modifiedTime desc",
  name: "name_natural",
  opened: "viewedByMeTime desc",
  shared: "sharedWithMeTime desc",
} as const;
