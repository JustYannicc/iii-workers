// The handlers of a Google Doc as a file in Drive: copying, renaming, starring, trashing, moving
// and its details, each through the google-drive worker's function, answered in this worker's
// words. Versions, sharing and downloads are in sharing-live.ts. The wide event gets the document's id and
// which Drive function was called, never a title or what anyone wrote.
import { Effect } from "effect";
import { copyFile, createFile, updateFile } from "google-drive/contracts";
import { implement } from "iii-effect";

import { DONE, drive, documentForChange, theDocument } from "./drive.ts";
import {
  copyDocument,
  documentDetails,
  moveDocument,
  renameDocument,
  starDocument,
  trashDocument,
} from "./files.ts";

export const copyDocumentLive = implement(copyDocument, (input) =>
  Effect.gen(function* copy() {
    const { file } = yield* documentForChange(input);
    const made = yield* drive(copyFile, {
      ...file,
      ...(input.title === undefined ? {} : { name: input.title }),
      ...(input.folder_id === undefined ? {} : { parent_id: input.folder_id }),
    });
    return { document_id: made.id, web_link: made.web_link };
  })
);

export const renameDocumentLive = implement(renameDocument, (input) =>
  Effect.gen(function* rename() {
    const { details, file } = yield* documentForChange(input);
    yield* drive(updateFile, { ...file, name: input.title });
    return { ...DONE, before: { title: details.name } };
  })
);

export const starDocumentLive = implement(starDocument, (input) =>
  Effect.gen(function* star() {
    const { file } = yield* documentForChange(input);
    yield* drive(updateFile, { ...file, starred: input.starred });
    return DONE;
  })
);

export const trashDocumentLive = implement(trashDocument, (input) =>
  Effect.gen(function* trash() {
    const { file } = yield* documentForChange(input);
    const { restorable_until } = yield* drive(updateFile, {
      ...file,
      trashed: input.restore !== true,
    });
    return { ...DONE, restorable_until };
  })
);

export const moveDocumentLive = implement(moveDocument, (input) =>
  Effect.gen(function* move() {
    const { details: now, file } = yield* documentForChange(input);
    if (input.shortcut === true) {
      yield* drive(createFile, {
        account: file.account,
        name: now.name,
        parent_id: input.folder_id,
        target_id: input.document_id,
        type: "shortcut",
      });
      return { ...DONE, before: { folder_ids: now.parents } };
    }
    yield* drive(updateFile, { ...file, add_parents: [input.folder_id] });
    return { ...DONE, before: { folder_ids: now.parents } };
  })
);

export const documentDetailsLive = implement(documentDetails, (input) =>
  Effect.gen(function* details() {
    const { details: found } = yield* theDocument(input);
    return {
      created_at: found.created_at,
      folder_ids: found.parents,
      modified_at: found.modified_at,
      owned_by_me: found.owned_by_me,
      shared: found.shared,
      starred: found.starred,
      title: found.name,
      trashed: found.trashed,
      web_link: found.web_link,
    };
  })
);

export const fileHandlers = [
  copyDocumentLive,
  renameDocumentLive,
  starDocumentLive,
  trashDocumentLive,
  moveDocumentLive,
  documentDetailsLive,
] as const;
