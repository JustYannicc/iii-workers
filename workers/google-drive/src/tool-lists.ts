import { Effect, Schema } from "effect";

import type { listPermissions, listRevisions } from "./contracts.ts";
import { refuse } from "./drive.ts";
import { driveTools, oneOf, pageOf, unreadable } from "./tools.ts";

interface OnFile {
  readonly account?: string;
  readonly file_id: string;
}
type OnItem = OnFile & { readonly id: string };

const text = Schema.optionalKey(Schema.String);
const Permission = Schema.Struct({
  displayName: text,
  emailAddress: text,
  expirationTime: text,
  id: Schema.optionalKey(Schema.NonEmptyString),
  pendingOwner: Schema.optionalKey(Schema.Boolean),
  role: Schema.optionalKey(Schema.NonEmptyString),
  type: Schema.optionalKey(Schema.NonEmptyString),
  view: text,
});

const Permissions = Schema.Struct({
  permissions: Schema.optionalKey(Schema.Array(Permission)),
});

export const permissionsOf = (input: OnFile) =>
  Effect.gen(function* access() {
    const { permissions } = yield* driveTools.callTool(
      "get_file_permissions",
      {
        account: input.account,
        arguments: { fileId: input.file_id },
      },
      Permissions
    );
    if (permissions === undefined) {
      return yield* unreadable("Google did not return a list of permissions");
    }
    return yield* Effect.all(
      permissions.map((each) => {
        const { id, role, type } = each;
        if (id === undefined || role === undefined || type === undefined) {
          return Effect.fail(
            unreadable("a permission lacks its id, type or role")
          );
        }
        // Google only sets pendingOwner when true. A domain's display name is not its address.
        return Effect.succeed({
          allow_discovery: null,
          display_name: each.displayName ?? null,
          domain: null,
          email: each.emailAddress ?? null,
          expires_at: each.expirationTime ?? null,
          id,
          pending_owner: each.pendingOwner ?? false,
          role,
          type,
          view: each.view ?? null,
        });
      })
    );
  });

export const permissionsByTools = (input: typeof listPermissions.input.Type) =>
  Effect.gen(function* list() {
    if (input.published_view === true) {
      return yield* refuse(
        400,
        "Google's tool cannot ask for permissions on the published view"
      );
    }
    const { next_page_token, rows } = yield* pageOf(
      input,
      "permissions",
      permissionsOf(input).pipe(
        Effect.map((all) => all.filter((each) => each.view !== "published"))
      )
    );
    return { next_page_token, permissions: rows };
  });

export const permissionByTools = (input: OnItem) =>
  Effect.gen(function* get() {
    const rows = yield* permissionsOf(input);
    const { view: _view, ...permission } = yield* oneOf(rows, input.id);
    return permission;
  });

const Revision = Schema.Struct({
  id: Schema.optionalKey(Schema.NonEmptyString),
  mimeType: Schema.optionalKey(Schema.NonEmptyString),
  modifiedTime: Schema.optionalKey(Schema.NonEmptyString),
  pinned: Schema.optionalKey(Schema.Boolean),
  publishMetadata: Schema.optionalKey(
    Schema.Struct({
      autoPublishEnabled: Schema.optionalKey(Schema.Boolean),
      publishedOutsideDomain: Schema.optionalKey(Schema.Boolean),
      publishedRevisionId: text,
      publishedUrl: text,
    })
  ),
});

const Revisions = Schema.Struct({
  revisions: Schema.optionalKey(Schema.Array(Revision)),
});
const revisionsOf = (input: OnFile) =>
  Effect.gen(function* versions() {
    const { revisions } = yield* driveTools.callTool(
      "list_file_revisions",
      {
        account: input.account,
        arguments: { fileId: input.file_id },
      },
      Revisions
    );
    if (revisions === undefined) {
      return yield* unreadable("Google did not return a list of versions");
    }
    return yield* Effect.all(
      revisions.map((each) => {
        const { id, mimeType, modifiedTime } = each;
        if (
          id === undefined ||
          mimeType === undefined ||
          modifiedTime === undefined ||
          !Number.isFinite(Date.parse(modifiedTime))
        ) {
          return Effect.fail(
            unreadable("a version lacks its id, type or modification time")
          );
        }
        return Effect.succeed({
          id,
          keep_forever: each.pinned ?? null,
          mime_type: mimeType,
          modified_at: modifiedTime,
          // A display name alone cannot say whether the editor was the signed-in person.
          modified_by: null,
          original_filename: null,
          published: each.publishMetadata === undefined ? null : true,
          size: null,
        });
      })
    );
  });

export const revisionsByTools = (input: typeof listRevisions.input.Type) =>
  Effect.gen(function* list() {
    const { next_page_token, rows } = yield* pageOf(
      input,
      "revisions",
      revisionsOf(input).pipe(
        Effect.map((all) =>
          all.toSorted(
            (a, b) => Date.parse(a.modified_at) - Date.parse(b.modified_at)
          )
        )
      )
    );
    return { next_page_token, revisions: rows };
  });

export const revisionByTools = (input: OnItem) =>
  Effect.gen(function* get() {
    return yield* oneOf(yield* revisionsOf(input), input.id);
  });
