import { given } from "connect/service";
import { byRoute, onItsWay } from "connect/tools";
// Sharing: permissions on a file or shared drive, and requests for access. Addresses go to
// Google and back to the caller, never onto the wide event.
import { Effect, Schema } from "effect";
import { heldTo } from "google-suite/asking";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { theFileNow, theOwnerNow } from "./as-read.ts";
import {
  createPermission,
  deletePermission,
  getAccessProposal,
  getPermission,
  listAccessProposals,
  listPermissions,
  resolveAccessProposal,
  updatePermission,
} from "./contracts.ts";
import { ask, at, below, note } from "./drive.ts";
import { service } from "./service.ts";
import { permissionsByTools, permissionByTools } from "./tool-lists.ts";

// https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions#Permission
const FIELDS =
  "id,type,role,emailAddress,domain,displayName,allowFileDiscovery,expirationTime,pendingOwner";
const GooglePermission = Schema.Struct({
  allowFileDiscovery: Schema.optionalKey(Schema.Boolean),
  displayName: Schema.optionalKey(Schema.String),
  domain: Schema.optionalKey(Schema.String),
  emailAddress: Schema.optionalKey(Schema.String),
  expirationTime: Schema.optionalKey(Schema.String),
  id: Schema.String,
  pendingOwner: Schema.optionalKey(Schema.Boolean),
  role: Schema.String,
  type: Schema.String,
});

const permission = (found: typeof GooglePermission.Type) => ({
  allow_discovery: found.allowFileDiscovery ?? null,
  display_name: found.displayName ?? null,
  domain: found.domain ?? null,
  email: found.emailAddress ?? null,
  expires_at: found.expirationTime ?? null,
  id: found.id,
  pending_owner: found.pendingOwner ?? false,
  role: found.role,
  type: found.type,
});

const noted = (fileId: string, found: typeof GooglePermission.Type) =>
  note({
    permission: {
      file_id: fileId,
      id: found.id,
      role: found.role,
      type: found.type,
    },
  });

/** A permission in a list says which view it is for, when it is for one. */
const Listed = Schema.Struct({
  ...GooglePermission.fields,
  view: Schema.optionalKey(Schema.String),
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/list
export const listPermissionsLive = implement(listPermissions, (input) =>
  byRoute({
    api: () =>
      ask(
        Schema.Struct({
          nextPageToken: Schema.optionalKey(Schema.String),
          permissions: Schema.optionalKey(Schema.Array(Listed)),
        }),
        {
          account: input.account,
          method: "GET",
          ...at("files/{file_id}/permissions", { file_id: input.file_id }),
          query: {
            fields: `nextPageToken,permissions(${FIELDS},view)`,
            includePermissionsForView:
              input.published_view === true ? "published" : undefined,
            pageSize: input.limit,
            pageToken: input.page_token,
            supportsAllDrives: true,
          },
        }
      ).pipe(
        Effect.tap((page) =>
          note({
            permissions: {
              count: page.permissions?.length ?? 0,
              file_id: input.file_id,
            },
          })
        ),
        Effect.map((page) => ({
          next_page_token: page.nextPageToken ?? null,
          permissions: (page.permissions ?? []).map((each) => ({
            ...permission(each),
            view: each.view ?? null,
          })),
        }))
      ),
    tools: () => permissionsByTools(input),
  }).pipe(onItsWay(service, input.account))
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/get
export const getPermissionLive = implement(getPermission, (input) =>
  byRoute({
    api: () =>
      ask(GooglePermission, {
        account: input.account,
        method: "GET",
        ...at("files/{file_id}/permissions/{id}", {
          file_id: input.file_id,
          id: input.id,
        }),
        query: { fields: FIELDS, supportsAllDrives: true },
      }).pipe(
        Effect.tap((found) => noted(input.file_id, found)),
        Effect.map(permission)
      ),
    tools: () => permissionByTools(input),
  }).pipe(onItsWay(service, input.account))
);

/** The file or shared drive a permission is on, once it is what the person read. */
const theSharedNow = Effect.fnUntraced(function* theSharedNow(
  input: Parameters<typeof theFileNow>[0] & { readonly is_drive?: true }
) {
  const seen = yield* theFileNow(input);
  yield* heldTo(
    "whether it is a shared drive",
    (seen.driveId === seen.id) === (input.is_drive === true)
  );
});

/** Whose a permission is, as the calls that ask name it. */
const whose = (found: typeof GooglePermission.Type) =>
  found.type === "anyone"
    ? "anyone"
    : (found.emailAddress ?? found.domain ?? "");

/** The permission a call names, once it is whose, and what, the person read. */
const thePermissionNow = Effect.fnUntraced(function* thePermissionNow(input: {
  readonly account?: string;
  readonly file_id: string;
  readonly id: string;
  readonly role_now: string;
  readonly whom: string;
}) {
  const found = yield* ask(GooglePermission, {
    account: input.account,
    method: "GET",
    ...at("files/{file_id}/permissions/{id}", {
      file_id: input.file_id,
      id: input.id,
    }),
    query: { fields: FIELDS, supportsAllDrives: true },
  });
  yield* heldTo(
    "whose permission it is",
    whose(found) !== "" && whose(found) === input.whom
  );
  yield* heldTo("what they may do now", found.role === input.role_now);
  return found;
});

/** Whether two times are the same moment, or neither is there. */
const sameTime = (one: string | null, other: string | null) =>
  one === null || other === null
    ? one === other
    : Date.parse(one) === Date.parse(other);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/create
export const createPermissionLive = implement(createPermission, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(createPermission);
    yield* theSharedNow(input);
    yield* theOwnerNow(input);
    return yield* ask(GooglePermission, {
      account: input.account,
      body: given({
        allowFileDiscovery: input.allow_discovery,
        domain: input.domain,
        emailAddress: input.email,
        expirationTime: input.expires_at,
        role: input.role,
        type: input.type,
      }),
      method: "POST",
      ...at("files/{file_id}/permissions", { file_id: input.file_id }),
      query: {
        emailMessage: input.message,
        fields: FIELDS,
        sendNotificationEmail: input.notify,
        supportsAllDrives: true,
        transferOwnership: input.transfer_ownership,
      },
    }).pipe(
      Effect.tap((found) => noted(input.file_id, found)),
      Effect.map(permission)
    );
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/update
export const updatePermissionLive = implement(updatePermission, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(updatePermission);
    yield* theSharedNow(input);
    const now = yield* thePermissionNow(input);
    yield* heldTo(
      "when it ends now",
      sameTime(now.expirationTime ?? null, input.expires_now)
    );
    yield* theOwnerNow(input);
    return yield* ask(GooglePermission, {
      account: input.account,
      body: given({ expirationTime: input.expires_at, role: input.role }),
      method: "PATCH",
      ...at("files/{file_id}/permissions/{id}", {
        file_id: input.file_id,
        id: input.id,
      }),
      query: {
        fields: FIELDS,
        removeExpiration: input.remove_expiration,
        supportsAllDrives: true,
        transferOwnership: input.transfer_ownership,
      },
    }).pipe(
      Effect.tap((found) => noted(input.file_id, found)),
      Effect.map(permission)
    );
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/delete
export const deletePermissionLive = implement(deletePermission, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(deletePermission);
    yield* theSharedNow(input);
    yield* thePermissionNow(input);
    return yield* ask(Schema.Unknown, {
      account: input.account,
      method: "DELETE",
      ...at("files/{file_id}/permissions/{id}", {
        file_id: input.file_id,
        id: input.id,
      }),
      query: { supportsAllDrives: true },
    }).pipe(
      Effect.tap(() =>
        note({
          permission: { deleted: true, file_id: input.file_id, id: input.id },
        })
      ),
      Effect.as({ id: input.id })
    );
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/accessproposals#AccessProposal
const GoogleProposal = Schema.Struct({
  createTime: Schema.String,
  fileId: Schema.String,
  proposalId: Schema.String,
  recipientEmailAddress: Schema.optionalKey(Schema.String),
  requestMessage: Schema.optionalKey(Schema.String),
  requesterEmailAddress: Schema.optionalKey(Schema.String),
  rolesAndViews: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        role: Schema.String,
        view: Schema.optionalKey(Schema.String),
      })
    )
  ),
});

const proposal = (found: typeof GoogleProposal.Type) => ({
  created_at: found.createTime,
  file_id: found.fileId,
  id: found.proposalId,
  message: found.requestMessage ?? null,
  recipient: found.recipientEmailAddress ?? null,
  requester: found.requesterEmailAddress ?? null,
  roles: (found.rolesAndViews ?? []).map((each) => ({
    role: each.role,
    view: each.view ?? null,
  })),
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/accessproposals/list
export const listAccessProposalsLive = implement(listAccessProposals, (input) =>
  ask(
    Schema.Struct({
      accessProposals: Schema.optionalKey(Schema.Array(GoogleProposal)),
      nextPageToken: Schema.optionalKey(Schema.String),
    }),
    {
      account: input.account,
      method: "GET",
      ...at("files/{file_id}/accessproposals", { file_id: input.file_id }),
      query: { pageSize: input.limit, pageToken: input.page_token },
    }
  ).pipe(
    Effect.tap((page) =>
      note({
        proposals: {
          count: page.accessProposals?.length ?? 0,
          file_id: input.file_id,
        },
      })
    ),
    Effect.map((page) => ({
      next_page_token: page.nextPageToken ?? null,
      proposals: (page.accessProposals ?? []).map(proposal),
    }))
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/accessproposals/get
export const getAccessProposalLive = implement(getAccessProposal, (input) =>
  ask(GoogleProposal, {
    account: input.account,
    method: "GET",
    ...at("files/{file_id}/accessproposals/{id}", {
      file_id: input.file_id,
      id: input.id,
    }),
  }).pipe(
    Effect.tap(() =>
      note({ proposal: { file_id: input.file_id, id: input.id } })
    ),
    Effect.map(proposal)
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/accessproposals/resolve
export const resolveAccessProposalLive = implement(
  resolveAccessProposal,
  (input) =>
    Effect.gen(function* asked() {
      yield* requirePersonApproval(resolveAccessProposal);
      yield* theFileNow(input);
      const asks = yield* ask(GoogleProposal, {
        account: input.account,
        method: "GET",
        ...at("files/{file_id}/accessproposals/{id}", {
          file_id: input.file_id,
          id: input.id,
        }),
      });
      yield* heldTo(
        "who asks for access",
        (asks.requesterEmailAddress ?? null) === input.requester &&
          (asks.recipientEmailAddress ?? null) === input.recipient
      );
      return yield* ask(Schema.Unknown, {
        account: input.account,
        body: given({
          action: input.action === "accept" ? "ACCEPT" : "DENY",
          role: input.roles,
          sendNotification: input.notify,
          view: input.view,
        }),
        method: "POST",
        ...below(
          at("files/{file_id}/accessproposals/{id}", {
            file_id: input.file_id,
            id: input.id,
          }),
          ":resolve"
        ),
      }).pipe(
        Effect.tap(() =>
          note({
            proposal: {
              action: input.action,
              file_id: input.file_id,
              id: input.id,
            },
          })
        ),
        Effect.as({ action: input.action, id: input.id })
      );
    })
);
