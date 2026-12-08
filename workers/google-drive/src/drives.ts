// Shared drives. Their names never go on the wide event.
import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import {
  createDrive,
  deleteDrive,
  getDrive,
  hideDrive,
  listDrives,
  unhideDrive,
  updateDrive,
} from "./contracts.ts";
import { ask, at, note } from "./drive.ts";

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives#Drive
const GoogleDrive = Schema.Struct({
  colorRgb: Schema.optionalKey(Schema.String),
  createdTime: Schema.optionalKey(Schema.String),
  hidden: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  name: Schema.String,
  themeId: Schema.optionalKey(Schema.String),
});

const shared = (found: typeof GoogleDrive.Type) => ({
  color: found.colorRgb ?? null,
  created_at: found.createdTime ?? null,
  hidden: found.hidden ?? false,
  id: found.id,
  name: found.name,
  theme_id: found.themeId ?? null,
});

const one = (
  account: string | undefined,
  request: {
    method: "GET" | "POST" | "PATCH";
    path: string;
    body?: unknown;
    query?: Readonly<Record<string, string | boolean | undefined>>;
  },
  facts: Readonly<Record<string, unknown>> = {}
) =>
  ask(GoogleDrive, { account, ...request }).pipe(
    Effect.tap((found) => note({ shared_drive: { id: found.id, ...facts } })),
    Effect.map(shared)
  );

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/list
export const listDrivesLive = implement(listDrives, (input) =>
  ask(
    Schema.Struct({
      drives: Schema.optionalKey(Schema.Array(GoogleDrive)),
      nextPageToken: Schema.optionalKey(Schema.String),
    }),
    {
      account: input.account,
      method: "GET",
      path: at("drives"),
      query: {
        pageSize: input.limit,
        pageToken: input.page_token,
        q: input.query,
        useDomainAdminAccess: input.as_admin,
      },
    }
  ).pipe(
    Effect.tap((page) =>
      note({ shared_drives: { count: page.drives?.length ?? 0 } })
    ),
    Effect.map((page) => ({
      drives: (page.drives ?? []).map(shared),
      next_page_token: page.nextPageToken ?? null,
    }))
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/get
export const getDriveLive = implement(getDrive, (input) =>
  one(input.account, {
    method: "GET",
    path: at("drives", input.id),
    query: { useDomainAdminAccess: input.as_admin },
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/create
// requestId makes the create idempotent: the same id again answers 409, not a second drive.
export const createDriveLive = implement(createDrive, (input) =>
  one(
    input.account,
    {
      body: { name: input.name },
      method: "POST",
      path: at("drives"),
      query: { requestId: input.request_id ?? randomUUID() },
    },
    { created: true }
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/update
export const updateDriveLive = implement(updateDrive, (input) =>
  one(
    input.account,
    {
      body: given({
        colorRgb: input.color,
        name: input.name,
        themeId: input.theme_id,
      }),
      method: "PATCH",
      path: at("drives", input.id),
      query: { useDomainAdminAccess: input.as_admin },
    },
    { renamed: input.name !== undefined }
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/delete
export const deleteDriveLive = implement(deleteDrive, (input) =>
  ask(Schema.Unknown, {
    account: input.account,
    method: "DELETE",
    path: at("drives", input.id),
    query: {
      allowItemDeletion: input.with_items,
      useDomainAdminAccess: input.as_admin,
    },
  }).pipe(
    Effect.tap(() =>
      note({
        shared_drive: {
          deleted: true,
          id: input.id,
          with_items: input.with_items ?? false,
        },
      })
    ),
    Effect.as({ id: input.id })
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/hide
export const hideDriveLive = implement(hideDrive, (input) =>
  one(
    input.account,
    { method: "POST", path: at("drives", input.id, "hide") },
    {
      hidden: true,
    }
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/unhide
export const unhideDriveLive = implement(unhideDrive, (input) =>
  one(
    input.account,
    { method: "POST", path: at("drives", input.id, "unhide") },
    {
      hidden: false,
    }
  )
);
