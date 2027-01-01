import { given } from "connect/service";
import { byRoute, onItsWay } from "connect/tools";
// A file's versions: what is known about them, keeping and publishing them, deleting them.
import { Effect, Schema } from "effect";
import { heldTo } from "google-suite/asking";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { theFileNow } from "./as-read.ts";
import {
  deleteRevision,
  getRevision,
  listRevisions,
  updateAnyRevision,
  updateRevision,
} from "./contracts.ts";
import { ask, at, note, person, User } from "./drive.ts";
import { service } from "./service.ts";
import { revisionsByTools, revisionByTools } from "./tool-lists.ts";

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
  byRoute({
    api: () =>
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
      ),
    tools: () => revisionsByTools(input),
  }).pipe(onItsWay(service, input.account))
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/get
export const getRevisionLive = implement(getRevision, (input) =>
  byRoute({
    api: () =>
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
      ),
    tools: () => revisionByTools(input),
  }).pipe(onItsWay(service, input.account))
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/update
const update = (
  input: {
    readonly account?: string;
    readonly file_id: string;
    readonly id: string;
  },
  body: Readonly<Record<string, boolean | undefined>>
) =>
  ask(GoogleRevision, {
    account: input.account,
    body: given(body),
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
  );

export const updateRevisionLive = implement(updateRevision, (input) =>
  update(input, { keepForever: input.keep_forever })
);

/** The version a call names, once it was made when the person read. */
export const theVersionNow = Effect.fnUntraced(function* theVersionNow(input: {
  readonly account?: string;
  readonly file_id: string;
  readonly id: string;
  readonly modified_at: string;
}) {
  const { modifiedTime } = yield* ask(
    Schema.Struct({ modifiedTime: Schema.String }),
    {
      account: input.account,
      method: "GET",
      ...revisions(input.file_id, input.id),
      query: { fields: "modifiedTime" },
    }
  );
  yield* heldTo(
    "when the version was made",
    Date.parse(modifiedTime) === Date.parse(input.modified_at)
  );
});

export const updateAnyRevisionLive = implement(updateAnyRevision, (input) =>
  Effect.gen(function* updateAny() {
    yield* requirePersonApproval(updateAnyRevision);
    yield* theFileNow(input);
    yield* theVersionNow(input);
    return yield* update(input, {
      keepForever: input.keep_forever,
      publishAuto: input.publish_auto,
      published: input.published,
      publishedOutsideDomain: input.published_outside_domain,
    });
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/delete
export const deleteRevisionLive = implement(deleteRevision, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(deleteRevision);
    yield* theFileNow(input);
    yield* theVersionNow(input);
    return yield* ask(Schema.Unknown, {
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
    );
  })
);
