// Shared drives have their own query terms and page tokens. Only names can be filtered.
import { Effect, Schema } from "effect";

import type { getDrive, listDrives, SharedDrive } from "./contracts.ts";
import { refuse } from "./drive.ts";
import { driveQuery } from "./tool-query.ts";
import { driveTools, unreadable } from "./tools.ts";

const flag = Schema.optionalKey(Schema.Boolean);
const Drive = Schema.Struct({
  createTime: Schema.optionalKey(Schema.String),
  hidden: flag,
  id: Schema.optionalKey(Schema.NonEmptyString),
  name: Schema.optionalKey(Schema.String),
  restrictions: Schema.optionalKey(
    Schema.Struct({
      copyRequiresWriterPermission: flag,
      domainUsersOnly: flag,
      driveMembersOnly: flag,
      sharingFoldersRequiresOrganizerPermission: flag,
    })
  ),
}).check(Schema.makeFilter((drive) => Object.keys(drive).length > 0));

const shared = (drive: typeof Drive.Type): typeof SharedDrive.Type => ({
  id: drive.id ?? null,
  name: drive.name ?? null,
  color: null,
  created_at: drive.createTime ?? null,
  hidden: drive.hidden ?? null,
  restrictions: {
    admin_managed: null,
    copy_requires_writer:
      drive.restrictions?.copyRequiresWriterPermission ?? null,
    domain_users_only: drive.restrictions?.domainUsersOnly ?? null,
    members_only: drive.restrictions?.driveMembersOnly ?? null,
    sharing_folders_requires_organizer:
      drive.restrictions?.sharingFoldersRequiresOrganizerPermission ?? null,
  },
});

// The tool documents an empty response as the last page.
const Drives = Schema.StructWithRest(
  Schema.Struct({
    nextPageToken: Schema.optionalKey(Schema.String),
    sharedDrives: Schema.optionalKey(Schema.Array(Drive)),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
).check(
  Schema.makeFilter((page) =>
    Object.keys(page).every(
      (key) => key === "sharedDrives" || key === "nextPageToken"
    )
  )
);

const asAdmin = () =>
  refuse(
    400,
    "Google's tools cannot read shared drives as a domain administrator"
  );

export const listDrivesByTools = (input: typeof listDrives.input.Type) =>
  Effect.gen(function* list() {
    if (input.as_admin === true) {
      return yield* asAdmin();
    }
    const query =
      input.query === undefined ? undefined : driveQuery(input.query);
    if (input.query !== undefined && query === undefined) {
      return yield* refuse(
        400,
        "Google's tool only searches shared drives by name using contains, = or !="
      );
    }
    const { nextPageToken, sharedDrives = [] } = yield* driveTools.callTool(
      "list_shared_drives",
      {
        account: input.account,
        arguments: {
          pageSize: input.limit ?? 10,
          ...(input.page_token !== undefined && {
            pageToken: input.page_token,
          }),
          ...(query !== undefined && { query }),
        },
      },
      Drives
    );
    if (sharedDrives.length > (input.limit ?? 10)) {
      return yield* unreadable(
        "Google returned more shared drives than the page holds"
      );
    }
    return {
      drives: sharedDrives.map(shared),
      next_page_token: nextPageToken === "" ? null : (nextPageToken ?? null),
    };
  });

export const getDriveByTools = (input: typeof getDrive.input.Type) =>
  Effect.gen(function* get() {
    if (input.as_admin === true) {
      return yield* asAdmin();
    }
    const result = yield* driveTools.callTool(
      "get_shared_drive_metadata",
      {
        account: input.account,
        arguments: { sharedDriveId: input.id },
      },
      Drive
    );
    if (result.id !== undefined && result.id !== input.id) {
      return yield* unreadable("Google returned a different shared drive");
    }
    return shared(result);
  });
