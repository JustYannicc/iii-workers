// The account as a whole: about, apps, changes, operations. Who the account belongs to goes to
// the caller, never onto the wide event.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  getAbout,
  getApp,
  getOperation,
  listApps,
  listChanges,
  startChanges,
} from "./contracts.ts";
import { ask, at, DriveFile, FIELDS, note, shaped } from "./drive.ts";

// https://developers.google.com/workspace/drive/api/reference/rest/v3/about#About
const About = Schema.Struct({
  canCreateDrives: Schema.optionalKey(Schema.Boolean),
  maxUploadSize: Schema.optionalKey(Schema.String),
  storageQuota: Schema.optionalKey(
    Schema.Struct({
      limit: Schema.optionalKey(Schema.String),
      usage: Schema.optionalKey(Schema.String),
      usageInDrive: Schema.optionalKey(Schema.String),
      usageInDriveTrash: Schema.optionalKey(Schema.String),
    })
  ),
  user: Schema.optionalKey(
    Schema.Struct({
      displayName: Schema.optionalKey(Schema.String),
      emailAddress: Schema.optionalKey(Schema.String),
      permissionId: Schema.optionalKey(Schema.String),
    })
  ),
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get
export const getAboutLive = implement(getAbout, ({ account }) =>
  ask(About, {
    account,
    method: "GET",
    ...at("about"),
    query: { fields: "user,storageQuota,maxUploadSize,canCreateDrives" },
  }).pipe(
    Effect.tap((about) =>
      note({ about: { unlimited: about.storageQuota?.limit === undefined } })
    ),
    Effect.map((about) => ({
      can_create_drives: about.canCreateDrives ?? false,
      max_upload_size: about.maxUploadSize ?? null,
      storage: {
        limit: about.storageQuota?.limit ?? null,
        usage: about.storageQuota?.usage ?? null,
        usage_in_drive: about.storageQuota?.usageInDrive ?? null,
        usage_in_trash: about.storageQuota?.usageInDriveTrash ?? null,
      },
      user: {
        email: about.user?.emailAddress ?? null,
        name: about.user?.displayName ?? null,
        permission_id: about.user?.permissionId ?? null,
      },
    }))
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/apps#App
const Mimes = Schema.optionalKey(Schema.Array(Schema.String));
const GoogleApp = Schema.Struct({
  authorized: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  installed: Schema.optionalKey(Schema.Boolean),
  name: Schema.String,
  objectType: Schema.optionalKey(Schema.String),
  primaryMimeTypes: Mimes,
  productUrl: Schema.optionalKey(Schema.String),
  secondaryMimeTypes: Mimes,
  supportsCreate: Schema.optionalKey(Schema.Boolean),
});

const app = (found: typeof GoogleApp.Type) => ({
  authorized: found.authorized ?? false,
  id: found.id,
  installed: found.installed ?? false,
  name: found.name,
  object_type: found.objectType ?? null,
  primary_mime_types: found.primaryMimeTypes ?? [],
  product_url: found.productUrl ?? null,
  secondary_mime_types: found.secondaryMimeTypes ?? [],
  supports_create: found.supportsCreate ?? false,
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/apps/list
export const listAppsLive = implement(listApps, (input) =>
  ask(
    Schema.Struct({
      defaultAppIds: Schema.optionalKey(Schema.Array(Schema.String)),
      items: Schema.optionalKey(Schema.Array(GoogleApp)),
    }),
    {
      account: input.account,
      method: "GET",
      ...at("apps"),
      query: {
        appFilterExtensions: input.extensions?.join(","),
        appFilterMimeTypes: input.mime_types?.join(","),
      },
    }
  ).pipe(
    Effect.tap((list) => note({ apps: { count: list.items?.length ?? 0 } })),
    Effect.map((list) => ({
      apps: (list.items ?? []).map(app),
      default_app_ids: list.defaultAppIds ?? [],
    }))
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/apps/get
export const getAppLive = implement(getApp, (input) =>
  ask(GoogleApp, {
    account: input.account,
    method: "GET",
    ...at("apps/{id}", { id: input.id }),
  }).pipe(
    Effect.tap(() => note({ app: { id: input.id } })),
    Effect.map(app)
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/getStartPageToken
export const startChangesLive = implement(startChanges, (input) =>
  ask(Schema.Struct({ startPageToken: Schema.String }), {
    account: input.account,
    method: "GET",
    ...at("changes/startPageToken"),
    query: { driveId: input.drive_id, supportsAllDrives: true },
  }).pipe(
    Effect.tap(() => note({ changes: { drive_id: input.drive_id ?? null } })),
    Effect.map((answer) => ({ page_token: answer.startPageToken }))
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/changes#Change
const GoogleChange = Schema.Struct({
  changeType: Schema.optionalKey(Schema.String),
  driveId: Schema.optionalKey(Schema.String),
  file: Schema.optionalKey(DriveFile),
  fileId: Schema.optionalKey(Schema.String),
  removed: Schema.optionalKey(Schema.Boolean),
  time: Schema.String,
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/list
export const listChangesLive = implement(listChanges, (input) =>
  ask(
    Schema.Struct({
      changes: Schema.optionalKey(Schema.Array(GoogleChange)),
      newStartPageToken: Schema.optionalKey(Schema.String),
      nextPageToken: Schema.optionalKey(Schema.String),
    }),
    {
      account: input.account,
      method: "GET",
      ...at("changes"),
      query: {
        driveId: input.drive_id,
        fields: `nextPageToken,newStartPageToken,changes(changeType,time,removed,fileId,driveId,file(${FIELDS}))`,
        includeItemsFromAllDrives: true,
        includeRemoved: input.include_removed,
        pageSize: input.limit,
        pageToken: input.page_token,
        supportsAllDrives: true,
      },
    }
  ).pipe(
    Effect.tap((page) =>
      note({
        changes: {
          count: page.changes?.length ?? 0,
          drive_id: input.drive_id ?? null,
          last_page: page.newStartPageToken !== undefined,
        },
      })
    ),
    Effect.map((page) => ({
      changes: (page.changes ?? []).map((change) => ({
        drive_id: change.driveId ?? null,
        file: change.file === undefined ? null : shaped(change.file),
        file_id: change.fileId ?? null,
        removed: change.removed ?? false,
        time: change.time,
        type: change.changeType ?? "file",
      })),
      new_start_page_token: page.newStartPageToken ?? null,
      next_page_token: page.nextPageToken ?? null,
    }))
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/operations/get
const Operation = Schema.Struct({
  done: Schema.optionalKey(Schema.Boolean),
  error: Schema.optionalKey(
    Schema.Struct({
      code: Schema.optionalKey(Schema.Int),
      message: Schema.optionalKey(Schema.String),
    })
  ),
  name: Schema.String,
});

export const getOperationLive = implement(getOperation, (input) =>
  ask(Operation, {
    account: input.account,
    method: "GET",
    ...at("operations/{name}", { name: input.name }),
  }).pipe(
    Effect.tap((found) =>
      note({ operation: { done: found.done ?? false, name: found.name } })
    ),
    Effect.map((found) => ({
      done: found.done ?? false,
      error:
        found.error === undefined
          ? null
          : {
              code: found.error.code ?? 0,
              message: found.error.message ?? "",
            },
      name: found.name,
    }))
  )
);
