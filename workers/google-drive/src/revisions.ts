import { given } from "connect/service";
// A file's versions: what is known about them, keeping and publishing them, deleting them.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  deleteRevision,
  getRevision,
  listRevisions,
  updateRevision,
} from "./contracts.ts";
import { ask, at, note, person, User } from "./drive.ts";

// https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions#Revision
const FIELDS =
  "id,mimeType,modifiedTime,keepForever,published,lastModifyingUser,originalFilename,size";
const GoogleRevision = Schema.Struct({
  id: Schema.String,
  keepForever: Schema.optionalKey(Schema.Boolean),
  lastModifyingUser: Schema.optionalKey(User),
  mimeType: Schema.String,
  modifiedTime: Schema.String,
  originalFilename: Schema.optionalKey(Schema.String),
  published: Schema.optionalKey(Schema.Boolean),
  size: Schema.optionalKey(Schema.String),
});

const revision = (found: typeof GoogleRevision.Type) => ({
  id: found.id,
  keep_forever: found.keepForever ?? null,
  mime_type: found.mimeType,
  modified_at: found.modifiedTime,
  modified_by:
    found.lastModifyingUser === undefined
      ? null
      : person(found.lastModifyingUser),
  original_filename: found.originalFilename ?? null,
  published: found.published ?? null,
  size: found.size ?? null,
});

const revisions = (fileId: string, id?: string) =>
  at(
    id === undefined
      ? "files/{fileId}/revisions"
      : "files/{fileId}/revisions/{id}",
    { fileId, id }
  );

// https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/list
export const listRevisionsLive = implement(listRevisions, (input) =>
  ask(
    Schema.Struct({
      nextPageToken: Schema.optionalKey(Schema.String),
      revisions: Schema.optionalKey(Schema.Array(GoogleRevision)),
    }),
    {
      account: input.account,
      method: "GET",
      ...revisions(input.file_id),
      query: {
        fields: `nextPageToken,revisions(${FIELDS})`,
        pageSize: input.limit,
        pageToken: input.page_token,
      },
    }
  ).pipe(
    Effect.tap((page) =>
      note({
        revisions: {
          count: page.revisions?.length ?? 0,
          file_id: input.file_id,
        },
      })
    ),
    Effect.map((page) => ({
      next_page_token: page.nextPageToken ?? null,
      revisions: (page.revisions ?? []).map(revision),
    }))
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/get
export const getRevisionLive = implement(getRevision, (input) =>
  ask(GoogleRevision, {
    account: input.account,
    method: "GET",
    ...revisions(input.file_id, input.id),
    query: { fields: FIELDS },
  }).pipe(
    Effect.tap(() =>
      note({ revision: { file_id: input.file_id, id: input.id } })
    ),
    Effect.map(revision)
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/update
export const updateRevisionLive = implement(updateRevision, (input) =>
  ask(GoogleRevision, {
    account: input.account,
    body: given({
      keepForever: input.keep_forever,
      publishAuto: input.publish_auto,
      published: input.published,
      publishedOutsideDomain: input.published_outside_domain,
    }),
    method: "PATCH",
    ...revisions(input.file_id, input.id),
    query: { fields: FIELDS },
  }).pipe(
    Effect.tap((found) =>
      note({
        revision: {
          file_id: input.file_id,
          id: input.id,
          keep_forever: found.keepForever ?? null,
          published: found.published ?? null,
        },
      })
    ),
    Effect.map(revision)
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/delete
export const deleteRevisionLive = implement(deleteRevision, (input) =>
  ask(Schema.Unknown, {
    account: input.account,
    method: "DELETE",
    ...revisions(input.file_id, input.id),
  }).pipe(
    Effect.tap(() =>
      note({
        revision: { deleted: true, file_id: input.file_id, id: input.id },
      })
    ),
    Effect.as({ id: input.id })
  )
);
