import { given } from "connect/service";
// Google Workspace's labels on a file.
import { Effect, Schema } from "effect";
import { heldTo } from "google-suite/asking";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { theFileNow } from "./as-read.ts";
import { listLabels, modifyLabels } from "./contracts.ts";
import { ask, at, note, refuse, User } from "./drive.ts";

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
const pageOf = (input: typeof listLabels.input.Type) =>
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
  );

export const listLabelsLive = implement(listLabels, (input) =>
  pageOf(input).pipe(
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

/**
 * The labels a call names, as the file has them now: Drive puts what is given for a field in the place
 * of everything it says, and takes a label off with all it says. Refuses what could not be handed back.
 */
const labelsNow = Effect.fnUntraced(function* labelsNow(
  input: typeof modifyLabels.input.Type
) {
  const named = new Set(input.changes.map(({ label_id }) => label_id));
  const found: (typeof GoogleLabel.Type)[] = [];
  let page_token: string | undefined;
  do {
    const page = yield* pageOf({
      ...given({ account: input.account, page_token }),
      file_id: input.file_id,
    });
    found.push(...(page.labels ?? []).filter(({ id }) => named.has(id)));
    page_token = page.nextPageToken;
  } while (page_token !== undefined);
  const isUnnamed = found
    .flatMap(({ fields = {} }) => Object.values(fields))
    .some(({ user = [] }) =>
      user.some(({ emailAddress }) => emailAddress === undefined)
    );
  if (isUnnamed) {
    return yield* refuse(
      409,
      "a label the call names has a person whose address Drive does not give, so it could not be handed back as it was: the person does it in Google Drive"
    );
  }
  return found.map(label);
});

type Change = (typeof modifyLabels.input.Type)["changes"][number];

const isSame = (some: readonly string[], others: readonly string[]) =>
  JSON.stringify(some.toSorted()) === JSON.stringify(others.toSorted());

/** Whether a change takes from the label, as it is now, just what the call says it does. */
const takesWhatItSays = (
  { fields = [], goes, label_id }: Change,
  before: readonly ReturnType<typeof label>[]
) => {
  const now = before.find(({ id }) => id === label_id)?.fields ?? [];
  if (goes !== undefined) {
    return isSame(
      goes,
      now.flatMap(({ values }) => values)
    );
  }
  return fields.every((field) => {
    const sets = [
      field.dates,
      field.integers,
      field.selections,
      field.texts,
      field.users,
    ].filter((values) => values !== undefined);
    const stays = new Set(sets.flat());
    // Drive may have the same address in other capitals: whoever has it stays.
    const people = new Set(field.users?.map((user) => user.toLowerCase()));
    const isChanged = field.unset === true || sets.length > 0;
    return isSame(
      field.goes,
      now.flatMap(({ id, values }) =>
        isChanged && id === field.field_id
          ? values.filter(
              (value) => !stays.has(value) && !people.has(value.toLowerCase())
            )
          : []
      )
    );
  });
};

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/modifyLabels
export const modifyLabelsLive = implement(modifyLabels, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(modifyLabels);
    yield* theFileNow(input);
    const before = yield* labelsNow(input);
    const has = new Set(before.map(({ id }) => id));
    if (
      input.changes.some(
        ({ label_id, remove }) => remove === true && !has.has(label_id)
      )
    ) {
      return yield* refuse(
        409,
        "the file does not have the label the call takes off, and nothing was changed: google-drive::labels::list has those it has"
      );
    }
    yield* heldTo(
      "what the labels say now and the change takes away (goes)",
      input.changes.every((change) => takesWhatItSays(change, before))
    );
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
        before,
        labels: (answer.modifiedLabels ?? []).map(label),
      }))
    );
  })
);
