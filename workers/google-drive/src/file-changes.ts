import { given } from "connect/service";
// Making and copying files. Every request is JSON: no bytes. Changing them is in file-updates.ts,
// deleting them in deletions.ts.
import { Effect, Schema } from "effect";
import { heldTo } from "google-suite/asking";
import { callerIs, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { seenAt, theFolderNow } from "./as-read.ts";
import {
  copyFile,
  createAnyFile,
  createFile,
  cseKeyService,
  generateIds,
} from "./contracts.ts";
import type { NewType } from "./contracts.ts";
import {
  ask,
  at,
  COPY_THERE,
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
const create = (
  input: Omit<typeof createFile.input.Type, "parent_id">,
  parent: string | undefined
) =>
  ask(DriveFileDetails, {
    account: input.account,
    body: given({
      description: input.description,
      mimeType: MIME[input.type],
      name: input.name,
      parents: parent === undefined ? undefined : [parent],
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
  );

export const createFileLive = implement(createFile, (input) =>
  Effect.gen(function* createHandler() {
    if (input.parent_id !== undefined) {
      yield* notShared(
        input.account,
        input.parent_id,
        "use google-drive::files::create-any, which needs the person's approval"
      );
    }
    return yield* create(input, input.parent_id);
  })
);

export const createAnyFileLive = implement(createAnyFile, (input) =>
  Effect.gen(function* createAny() {
    yield* requirePersonApproval(createAnyFile);
    yield* theFolderNow(input.account, input.folder);
    if (input.target_id !== undefined) {
      const target = yield* seenAt(input.account, input.target_id);
      yield* heldTo("the file it points to", target.name === input.target_name);
    }
    return yield* create(input, input.folder.id);
  })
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
    yield* notShared(input.account, folder, COPY_THERE);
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
