import { given } from "connect/service";
// Google Workspace's labels on a file.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { theFileNow } from "./as-read.ts";
import { listLabels, modifyLabels } from "./contracts.ts";
import { ask, at, note, User } from "./drive.ts";

// https://developers.google.com/workspace/drive/api/reference/rest/v3/Label
const Values = Schema.optionalKey(Schema.Array(Schema.String));
const GoogleLabel = Schema.Struct({
  fields: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        dateString: Values,
        id: Schema.optionalKey(Schema.String),
        integer: Values,
        selection: Values,
        text: Values,
        user: Schema.optionalKey(Schema.Array(User)),
        valueType: Schema.optionalKey(Schema.String),
      })
    )
  ),
  id: Schema.String,
  revisionId: Schema.optionalKey(Schema.String),
});

const label = (found: typeof GoogleLabel.Type) => ({
  fields: Object.entries(found.fields ?? {}).map(([id, field]) => ({
    id: field.id ?? id,
    type: field.valueType ?? "unknown",
    values: [
      ...(field.text ?? []),
      ...(field.integer ?? []),
      ...(field.dateString ?? []),
      ...(field.selection ?? []),
      ...(field.user ?? []).flatMap((user) =>
        user.emailAddress === undefined ? [] : [user.emailAddress]
      ),
    ],
  })),
  id: found.id,
  revision_id: found.revisionId ?? null,
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/listLabels
export const listLabelsLive = implement(listLabels, (input) =>
  ask(
    Schema.Struct({
      labels: Schema.optionalKey(Schema.Array(GoogleLabel)),
      nextPageToken: Schema.optionalKey(Schema.String),
    }),
    {
      account: input.account,
      method: "GET",
      ...at("files/{file_id}/listLabels", { file_id: input.file_id }),
      query: { maxResults: input.limit, pageToken: input.page_token },
    }
  ).pipe(
    Effect.tap((page) =>
      note({
        labels: { count: page.labels?.length ?? 0, file_id: input.file_id },
      })
    ),
    Effect.map((page) => ({
      labels: (page.labels ?? []).map(label),
      next_page_token: page.nextPageToken ?? null,
    }))
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/modifyLabels
export const modifyLabelsLive = implement(modifyLabels, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(modifyLabels);
    yield* theFileNow(input);
    return yield* ask(
      Schema.Struct({
        modifiedLabels: Schema.optionalKey(Schema.Array(GoogleLabel)),
      }),
      {
        account: input.account,
        body: {
          labelModifications: input.changes.map((change) =>
            given({
              fieldModifications: change.fields?.map((field) =>
                given({
                  fieldId: field.field_id,
                  setDateValues: field.dates,
                  setIntegerValues: field.integers,
                  setSelectionValues: field.selections,
                  setTextValues: field.texts,
                  setUserValues: field.users,
                  unsetValues: field.unset,
                })
              ),
              labelId: change.label_id,
              removeLabel: change.remove,
            })
          ),
        },
        method: "POST",
        ...at("files/{file_id}/modifyLabels", { file_id: input.file_id }),
      }
    ).pipe(
      Effect.tap(() =>
        note({
          labels: { changes: input.changes.length, file_id: input.file_id },
        })
      ),
      Effect.map((answer) => ({
        labels: (answer.modifiedLabels ?? []).map(label),
      }))
    );
  })
);
