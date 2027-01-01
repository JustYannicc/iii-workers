// Shared drives. Their names never go on the wide event.
import { randomUUID } from "node:crypto";

import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { heldTo } from "google-suite/asking";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { driveName } from "./as-read.ts";
import {
  createDrive,
  deleteDrive,
  getDrive,
  hideDrive,
  listDrives,
  unhideDrive,
  updateAnyDrive,
  updateDrive,
} from "./contracts.ts";
import { inBin } from "./deletions.ts";
import { ask, at, note } from "./drive.ts";
import type { At } from "./drive.ts";
import { listDrivesByTools, getDriveByTools } from "./tool-drives.ts";
import { onDrive } from "./tools.ts";

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives#Drive
// themeId is write-only: a drive answers its color, not the theme it came from.
const FIELDS = "id,name,colorRgb,createdTime,hidden,restrictions";
const Restrictions = Schema.Struct({
  adminManagedRestrictions: Schema.optionalKey(Schema.Boolean),
  copyRequiresWriterPermission: Schema.optionalKey(Schema.Boolean),
  domainUsersOnly: Schema.optionalKey(Schema.Boolean),
  driveMembersOnly: Schema.optionalKey(Schema.Boolean),
  sharingFoldersRequiresOrganizerPermission: Schema.optionalKey(Schema.Boolean),
});
const GoogleDrive = Schema.Struct({
  colorRgb: Schema.optionalKey(Schema.String),
  createdTime: Schema.optionalKey(Schema.String),
  hidden: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  name: Schema.String,
  restrictions: Schema.optionalKey(Restrictions),
});

const shared = (found: typeof GoogleDrive.Type) => ({
  color: found.colorRgb ?? null,
  created_at: found.createdTime ?? null,
  hidden: found.hidden ?? false,
  id: found.id,
  name: found.name,
  restrictions: {
    admin_managed: found.restrictions?.adminManagedRestrictions ?? false,
    copy_requires_writer:
      found.restrictions?.copyRequiresWriterPermission ?? false,
    domain_users_only: found.restrictions?.domainUsersOnly ?? false,
    members_only: found.restrictions?.driveMembersOnly ?? false,
    sharing_folders_requires_organizer:
      found.restrictions?.sharingFoldersRequiresOrganizerPermission ?? false,
  },
});

const one = (
  account: string | undefined,
  request: {
    method: "GET" | "POST" | "PATCH";
    path: string;
    params?: At["params"];
    body?: unknown;
    query?: Readonly<Record<string, string | boolean | undefined>>;
  },
  facts: Readonly<Record<string, unknown>> = {}
) =>
  ask(GoogleDrive, {
    account,
    ...request,
    query: { ...request.query, fields: FIELDS },
  }).pipe(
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
      ...at("drives"),
      query: {
        fields: `nextPageToken,drives(${FIELDS})`,
        pageSize: input.limit,
        pageToken: input.page_token,
        q: input.query,
        useDomainAdminAccess: input.as_admin,
      },
    }
  )
    .pipe(
      Effect.tap((page) =>
        note({ shared_drives: { count: page.drives?.length ?? 0 } })
      ),
      Effect.map((page) => ({
        drives: (page.drives ?? []).map(shared),
        next_page_token: page.nextPageToken ?? null,
      }))
    )
    .pipe(onDrive(input.account, () => listDrivesByTools(input)))
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/get
export const getDriveLive = implement(getDrive, (input) =>
  one(input.account, {
    method: "GET",
    ...at("drives/{id}", { id: input.id }),
    query: { useDomainAdminAccess: input.as_admin },
  }).pipe(onDrive(input.account, () => getDriveByTools(input)))
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/create
// requestId makes the create idempotent: the same id again answers 409, not a second drive.
export const createDriveLive = implement(createDrive, (input) =>
  one(
    input.account,
    {
      body: { name: input.name },
      method: "POST",
      ...at("drives"),
      query: { requestId: input.request_id ?? randomUUID() },
    },
    { created: true }
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/update
const update = (
  input: {
    readonly account?: string;
    readonly as_admin?: boolean;
    readonly id: string;
  },
  body: {
    readonly colorRgb?: string;
    readonly name?: string;
    readonly restrictions?: typeof Restrictions.Type;
    readonly themeId?: string;
  }
) =>
  one(
    input.account,
    {
      body,
      method: "PATCH",
      ...at("drives/{id}", { id: input.id }),
      query: { useDomainAdminAccess: input.as_admin },
    },
    { renamed: body.name !== undefined }
  );

export const updateDriveLive = implement(updateDrive, (input) =>
  Effect.gen(function* updateHandler() {
    const was = yield* one(input.account, {
      method: "GET",
      ...at("drives/{id}", { id: input.id }),
    });
    const now = yield* update(
      input,
      given({ colorRgb: input.color, name: input.name })
    );
    return {
      ...now,
      before: given({
        color: input.color === undefined ? undefined : was.color,
        name: input.name === undefined ? undefined : was.name,
      }),
    };
  })
);

/** The shared drive a call names, once it is called what the person read. */
const theDriveNow = Effect.fnUntraced(function* theDriveNow(input: {
  readonly account?: string;
  readonly as_admin?: boolean;
  readonly id: string;
  readonly name_now: string;
}) {
  const name = yield* driveName(input.account, input.id, input.as_admin);
  yield* heldTo("the shared drive's name", name === input.name_now);
});

export const updateAnyDriveLive = implement(updateAnyDrive, (input) =>
  Effect.gen(function* updateAny() {
    yield* requirePersonApproval(updateAnyDrive);
    yield* theDriveNow(input);
    const { restrictions } = input;
    return yield* update(
      input,
      given({
        colorRgb: input.color,
        name: input.name,
        restrictions:
          restrictions === undefined
            ? undefined
            : given({
                adminManagedRestrictions: restrictions.admin_managed,
                copyRequiresWriterPermission: restrictions.copy_requires_writer,
                domainUsersOnly: restrictions.domain_users_only,
                driveMembersOnly: restrictions.members_only,
                sharingFoldersRequiresOrganizerPermission:
                  restrictions.sharing_folders_requires_organizer,
              }),
        themeId: input.theme_id,
      })
    );
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/delete
export const deleteDriveLive = implement(deleteDrive, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(deleteDrive);
    yield* theDriveNow(input);
    if (input.files_in_bin !== undefined) {
      const { files, fingerprint } = yield* inBin({
        account: input.account,
        drive_id: input.id,
      });
      yield* heldTo(
        "what is in its bin",
        files === input.files_in_bin && fingerprint === input.bin_fingerprint
      );
    }
    return yield* ask(Schema.Unknown, {
      account: input.account,
      method: "DELETE",
      ...at("drives/{id}", { id: input.id }),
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
    );
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/hide
export const hideDriveLive = implement(hideDrive, (input) =>
  one(
    input.account,
    { method: "POST", ...at("drives/{id}/hide", { id: input.id }) },
    {
      hidden: true,
    }
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/unhide
export const unhideDriveLive = implement(unhideDrive, (input) =>
  one(
    input.account,
    { method: "POST", ...at("drives/{id}/unhide", { id: input.id }) },
    {
      hidden: false,
    }
  )
);
