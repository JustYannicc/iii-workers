// Deleting for good, each once the person approved exactly that: a file, and everything in a bin.
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { heldTo } from "google-suite/asking";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { driveName, othersHave, theFileNow } from "./as-read.ts";
import { deleteFile, emptyTrash, previewEmptyTrash } from "./contracts.ts";
import { ask, at, fileAt, note, refuse } from "./drive.ts";

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/delete
export const deleteFileLive = implement(deleteFile, (input) =>
  Effect.gen(function* remove() {
    yield* requirePersonApproval(deleteFile);
    const { account, id } = input;
    const seen = yield* theFileNow({
      account,
      file_id: id,
      file_name: input.name,
      mime_type: input.mime_type,
    });
    yield* heldTo(
      "whether others have the file",
      othersHave(seen) === input.others_have_it
    );
    yield* ask(Schema.Unknown, {
      account,
      method: "DELETE",
      ...fileAt(id),
      query: { supportsAllDrives: true },
    });
    yield* note({ file: { deleted: true, id } });
    return { id };
  })
);

/** Drive's most on a page, and how many pages of a bin are counted before it is too full to say. */
const PAGE = 1000;
const MOST_PAGES = 10;
const LATEST = 3;

const Bin = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String })
  ),
  incompleteSearch: Schema.optionalKey(Schema.Boolean),
  nextPageToken: Schema.optionalKey(Schema.String),
});

/** Everything in a bin, counted to its end: a part of it would hide the rest from the person. */
export const inBin = Effect.fnUntraced(function* inBin(input: {
  readonly account?: string | undefined;
  readonly drive_id?: string | undefined;
}) {
  const ids: string[] = [];
  const names: string[] = [];
  let token: string | undefined;
  let pages = 0;
  do {
    if (pages === MOST_PAGES) {
      return yield* refuse(
        413,
        `the bin holds more than ${PAGE * MOST_PAGES} files, too many to say what goes: the person empties it in Drive`
      );
    }
    const page = yield* ask(Bin, {
      account: input.account,
      method: "GET",
      ...at("files"),
      query: {
        corpora: input.drive_id === undefined ? "user" : "drive",
        driveId: input.drive_id,
        fields: "nextPageToken,incompleteSearch,files(id,name)",
        includeItemsFromAllDrives: input.drive_id !== undefined,
        orderBy: "modifiedTime desc",
        pageSize: PAGE,
        pageToken: token,
        q:
          input.drive_id === undefined
            ? "trashed = true and 'me' in owners"
            : "trashed = true",
        supportsAllDrives: true,
      },
    });
    if (page.incompleteSearch === true) {
      return yield* refuse(
        503,
        "Drive could not look through the whole bin, so what would go is not known"
      );
    }
    ids.push(...page.files.map(({ id }) => id));
    names.push(...page.files.map(({ name }) => name));
    token = page.nextPageToken;
    pages += 1;
  } while (token !== undefined);
  return {
    files: ids.length,
    fingerprint: createHash("sha256")
      .update(ids.toSorted().join("\n"))
      .digest("hex"),
    latest: names.slice(0, LATEST),
  };
});

export const previewEmptyTrashLive = implement(previewEmptyTrash, (input) =>
  inBin(input).pipe(
    Effect.tap(({ files }) =>
      note({ trash: { drive_id: input.drive_id ?? null, files } })
    )
  )
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/emptyTrash
export const emptyTrashLive = implement(emptyTrash, (input) =>
  Effect.gen(function* empty() {
    yield* requirePersonApproval(emptyTrash);
    if (input.drive_id !== undefined) {
      const name = yield* driveName(input.account, input.drive_id);
      yield* heldTo("the shared drive's name", name === input.drive_name);
    }
    const now = yield* inBin(input);
    yield* heldTo(
      "what is in the bin",
      now.files === input.files &&
        now.fingerprint === input.fingerprint &&
        JSON.stringify(now.latest) === JSON.stringify(input.latest)
    );
    yield* ask(Schema.Unknown, {
      account: input.account,
      method: "DELETE",
      ...at("files/trash"),
      query: { driveId: input.drive_id },
    });
    yield* note({
      trash: { drive_id: input.drive_id ?? null, files: input.files },
    });
    return { emptied: true };
  })
);
