// The handlers of a Google Doc as a file in Drive: copying, renaming, starring, trashing, moving
// and its details, each through the google-drive worker's function, answered in this worker's
// words. Versions, sharing and downloads are in sharing-live.ts. The wide event gets the document's id and
// which Drive function was called, never a title or what anyone wrote.
import { Effect } from "effect";
import {
  copyFile,
  createFile,
  getFile,
  updateFile,
} from "google-drive/contracts";
import { implement } from "iii-effect";

import { accountOf, DONE, drive, onDocument } from "./drive.ts";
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
    const file = yield* onDocument(input);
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
    const file = yield* onDocument(input);
    yield* drive(updateFile, { ...file, name: input.title });
    return DONE;
  })
);

export const starDocumentLive = implement(starDocument, (input) =>
  Effect.gen(function* star() {
    const file = yield* onDocument(input);
    yield* drive(updateFile, { ...file, starred: input.starred });
    return DONE;
  })
);

export const trashDocumentLive = implement(trashDocument, (input) =>
  Effect.gen(function* trash() {
    const file = yield* onDocument(input);
    yield* drive(updateFile, { ...file, trashed: input.restore !== true });
    return DONE;
  })
);

export const moveDocumentLive = implement(moveDocument, (input) =>
  Effect.gen(function* move() {
    const file = yield* onDocument(input);
    const now = yield* drive(getFile, file);
    if (input.shortcut === true) {
      yield* drive(createFile, {
        ...accountOf(input),
        name: now.name,
        parent_id: input.folder_id,
        target_id: input.document_id,
        type: "shortcut",
      });
      return DONE;
    }
    yield* drive(updateFile, {
      ...file,
      add_parents: [input.folder_id],
      remove_parents: now.parents.filter((each) => each !== input.folder_id),
    });
    return DONE;
  })
);

export const documentDetailsLive = implement(documentDetails, (input) =>
  Effect.gen(function* details() {
    const file = yield* onDocument(input);
    const found = yield* drive(getFile, file);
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
