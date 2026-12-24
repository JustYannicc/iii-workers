import { given } from "connect/service";
// Making, changing and removing files, and the labels on them. Every request is JSON: no bytes.
import { Effect, Schema } from "effect";
import { callerIs, implement } from "iii-effect";

import {
  copyFile,
  createFile,
  cseKeyService,
  deleteFile,
  emptyTrash,
  generateIds,
  listLabels,
  modifyLabels,
  updateFile,
} from "./contracts.ts";
import type { NewType } from "./contracts.ts";
import {
  ask,
  at,
  DETAIL_FIELDS,
  detailed,
  DriveFileDetails,
  fileAt,
  FORM,
  note,
  notShared,
  ONLY_MINE,
  refuse,
  SHORTCUT,
  SPREADSHEET,
  User,
} from "./drive.ts";

const MIME: Readonly<Record<typeof NewType.Type, string>> = {
  document: "application/vnd.google-apps.document",
  drawing: "application/vnd.google-apps.drawing",
  folder: "application/vnd.google-apps.folder",
  presentation: "application/vnd.google-apps.presentation",
  shortcut: "application/vnd.google-apps.shortcut",
  spreadsheet: "application/vnd.google-apps.spreadsheet",
};

const ALL_DRIVES = { fields: DETAIL_FIELDS, supportsAllDrives: true };

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/create
export const createFileLive = implement(createFile, (input) =>
  ask(DriveFileDetails, {
    account: input.account,
    body: given({
      description: input.description,
      mimeType: MIME[input.type],
      name: input.name,
      parents: input.parent_id === undefined ? undefined : [input.parent_id],
      shortcutDetails:
        input.target_id === undefined
          ? undefined
          : { targetId: input.target_id },
    }),
    method: "POST",
    ...at("files"),
    query: { ...ALL_DRIVES, ...ONLY_MINE },
  }).pipe(
    Effect.tap((file) => note({ file: { id: file.id, type: input.type } })),
    Effect.map(detailed)
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update
export const updateFileLive = implement(updateFile, (input) =>
  ask(DriveFileDetails, {
    account: input.account,
    body: given({
      contentRestrictions:
        input.locked === undefined
          ? undefined
          : [
              given({
                readOnly: input.locked,
                // Drive keeps a reason only on a lock.
                reason: input.locked ? input.lock_reason : undefined,
              }),
            ],
      copyRequiresWriterPermission:
        input.viewers_can_copy === undefined
          ? undefined
          : !input.viewers_can_copy,
      description: input.description,
      folderColorRgb: input.folder_color,
      name: input.name,
      starred: input.starred,
      trashed: input.trashed,
      writersCanShare: input.editors_can_share,
    }),
    method: "PATCH",
    ...at("files/{id}", { id: input.id }),
    query: {
      ...ALL_DRIVES,
      addParents: input.add_parents?.join(","),
      removeParents: input.remove_parents?.join(","),
    },
  }).pipe(
    Effect.tap(() =>
      note({
        file: {
          id: input.id,
          moved:
            input.add_parents !== undefined ||
            input.remove_parents !== undefined,
          locked: input.locked ?? null,
          renamed: input.name !== undefined,
          trashed: input.trashed ?? null,
        },
      })
    ),
    Effect.map(detailed)
  )
);

/** Google's own types a copy of which is only a copy; a file that is none of Google's is one too. */
const PLAIN_COPIES: ReadonlySet<string> = new Set([
  MIME.document,
  MIME.drawing,
  MIME.presentation,
]);
const isPlainCopy = (type: string) =>
  !type.startsWith("application/vnd.google-apps.") || PLAIN_COPIES.has(type);

/** Why the open function leaves a file of this type to one that asks. */
const asksFirst = (type: string) => {
  if (type === SHORTCUT) {
    return "the file is a shortcut, and what it points to may be any file: copy that one by its own id, the original's shortcut_to";
  }
  // Only the form says which sheet its answers go to, so of a sheet it cannot be told.
  // https://developers.google.com/workspace/forms/api/reference/rest/v1/forms#Form.FIELDS.linked_sheet_id
  const why =
    type === SPREADSHEET
      ? "a Google Sheet, whose copy brings a copy of the form it collects answers from, if it has one"
      : "of a type whose copy may do or show more than the file itself";
  return `the file is ${why}: use google-drive::files::copy-any, which needs the person's approval`;
};
const isForms = (worker: string) => worker === "google-forms";

/** What a file is, and the folders it is in as far as the account sees them. */
const Original = Schema.Struct({
  mimeType: Schema.String,
  parents: Schema.optionalKey(Schema.Array(Schema.String)),
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/copy
export const copyFileLive = implement(copyFile, (input) =>
  Effect.gen(function* copy() {
    // Without a folder the copy goes next to the original, or to My Drive where the account cannot
    // see that folder. It is always named, so the copy lands in the folder that was looked at.
    const original = yield* ask(Original, {
      account: input.account,
      method: "GET",
      ...fileAt(input.id),
      query: { fields: "mimeType,parents", supportsAllDrives: true },
    });
    // Google does not say whether the copy of a published form starts out taking answers. Only
    // google-forms' own copy, which a deployment decides on for that, comes through here.
    if (original.mimeType === FORM && !(yield* callerIs(isForms))) {
      return yield* refuse(
        403,
        "the file is a Google Form, whose copy may be public: use google-drive::files::copy-any, which needs the person's approval"
      );
    }
    if (original.mimeType !== FORM && !isPlainCopy(original.mimeType)) {
      return yield* refuse(403, asksFirst(original.mimeType));
    }
    const folder = input.parent_id ?? original.parents?.[0] ?? "root";
    yield* notShared(input.account, folder);
    const made = yield* ask(DriveFileDetails, {
      account: input.account,
      body: given({ name: input.name, parents: [folder] }),
      method: "POST",
      ...at("files/{id}/copy", { id: input.id }),
      query: { ...ALL_DRIVES, ...ONLY_MINE },
    });
    yield* note({ file: { copy_id: made.id, id: input.id } });
    return detailed(made);
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/delete
export const deleteFileLive = implement(deleteFile, ({ account, id }) =>
  ask(Schema.Unknown, {
    account,
    method: "DELETE",
    ...at("files/{id}", { id }),
    query: { supportsAllDrives: true },
  }).pipe(
    Effect.tap(() => note({ file: { deleted: true, id } })),
    Effect.as({ id })
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/emptyTrash
export const emptyTrashLive = implement(emptyTrash, (input) =>
  ask(Schema.Unknown, {
    account: input.account,
    method: "DELETE",
    ...at("files/trash"),
    query: { driveId: input.drive_id },
  }).pipe(
    Effect.tap(() => note({ trash: { drive_id: input.drive_id ?? null } })),
    Effect.as({ emptied: true })
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/generateIds
export const generateIdsLive = implement(generateIds, (input) =>
  ask(Schema.Struct({ ids: Schema.Array(Schema.String) }), {
    account: input.account,
    method: "GET",
    ...at("files/generateIds"),
    query: { count: input.count ?? 10, space: "drive" },
  }).pipe(Effect.tap(({ ids }) => note({ ids: { count: ids.length } })))
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/generateCseToken
// Google's answer also has the token (`jwt`), which connect withholds (service.ts): not read here.
const CseToken = Schema.Struct({
  currentKaclsId: Schema.optionalKey(Schema.String),
  currentKaclsName: Schema.optionalKey(Schema.String),
  fileId: Schema.String,
});

export const cseKeyServiceLive = implement(cseKeyService, (input) =>
  ask(CseToken, {
    account: input.account,
    method: "GET",
    ...at("files/generateCseToken"),
    query: { fileId: input.file_id },
  }).pipe(
    Effect.tap((token) => note({ file: { id: token.fileId } })),
    Effect.map((token) => ({
      file_id: token.fileId,
      kacls_id: token.currentKaclsId ?? null,
      kacls_name: token.currentKaclsName ?? null,
    }))
  )
);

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
  ask(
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
  )
);
