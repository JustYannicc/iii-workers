// What reaches others, or may, each run once the person approved exactly that call: a new version of
// a file, and a copy google-drive::files::copy leaves out.
import { given } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { othersHave, seenAt, theFolderNow } from "./as-read.ts";
import { newVersion } from "./bytes.ts";
import { copyAnyFile, replaceFile } from "./contracts.ts";
import type { NamedFile } from "./contracts.ts";
import {
  ask,
  at,
  CONVERT,
  DETAIL_FIELDS,
  detailed,
  DriveFileDetails,
  fileAt,
  note,
  ONLY_MINE,
  refuse,
} from "./drive.ts";
import { service } from "./service.ts";

type Account = string | undefined;

/** The file with that id, which has to be what the person read. */
const asApproved = (account: Account, file: NamedFile) =>
  Effect.gen(function* same() {
    const seen = yield* seenAt(account, file.id);
    if (
      seen.name !== file.name ||
      seen.mimeType !== file.mime_type ||
      (seen.size ?? null) !== file.size
    ) {
      return yield* refuse(
        409,
        `Drive has another name, type or size for ${file.id} than the ones approved (read it with google-drive::files::get)`
      );
    }
    return seen;
  });

export const replaceFileLive = implement(replaceFile, (input) =>
  Effect.gen(function* replace() {
    yield* requirePersonApproval(replaceFile);
    const { account, file, from } = input;
    yield* asApproved(account, file);
    const source = yield* asApproved(account, from);
    // Nobody else can change what the person approved between their yes and this, and no function an
    // agent may call without asking changes a file's bytes. Should one ever, the approval has to name
    // the content too, by Drive's md5Checksum.
    if (source.shared !== false || source.ownedByMe !== true) {
      return yield* refuse(
        403,
        "the file the content comes from is shared or somebody else's, who could change it: upload the content as a file of the person's own"
      );
    }
    const { base64, blanked } = yield* service.download({
      account,
      method: "GET",
      ...fileAt(from.id),
      query: { alt: "media", supportsAllDrives: true },
      // What becomes the new version is what Drive itself answers.
      redirects: "none",
    });
    yield* note({
      file: { file_changed: blanked === true, from_id: from.id, id: file.id },
    });
    if (blanked === true) {
      return yield* refuse(
        409,
        "the content did not come byte for byte as Drive has it (a person can download it and upload it as a new version in Drive)"
      );
    }
    if (String(Buffer.byteLength(base64, "base64")) !== from.size) {
      return yield* refuse(409, "the content is not of the size approved");
    }
    const made = yield* newVersion(account, file.id, {
      base64,
      content_type: from.mime_type,
    });
    yield* note({
      file: { from_id: from.id, id: file.id, new_version: true },
    });
    return detailed(made);
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/copy
export const copyAnyFileLive = implement(copyAnyFile, (input) =>
  Effect.gen(function* copyAny() {
    yield* requirePersonApproval(copyAnyFile);
    const { account, file, folder } = input;
    yield* asApproved(account, file);
    const into = yield* theFolderNow(account, folder);
    const made = yield* ask(DriveFileDetails, {
      account,
      body: given({
        mimeType:
          input.convert_to === undefined
            ? undefined
            : CONVERT[input.convert_to],
        name: input.new_name,
        parents: [folder.id],
      }),
      method: "POST",
      ...at("files/{id}/copy", { id: file.id }),
      query: { fields: DETAIL_FIELDS, supportsAllDrives: true, ...ONLY_MINE },
    });
    yield* note({
      file: {
        converted: input.convert_to ?? null,
        copy_id: made.id,
        id: file.id,
        to_shared: othersHave(into),
      },
    });
    return detailed(made);
  })
);
