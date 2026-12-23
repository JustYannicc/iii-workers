// What reaches others, or may, each run once the person approved exactly that call: a new version of
// a file, and a copy google-drive::files::copy leaves out.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { newVersion } from "./bytes.ts";
import {
  copyAnyFile,
  describeCopyAny,
  describeReplace,
  replaceFile,
} from "./contracts.ts";
import type { NamedFile } from "./contracts.ts";
import {
  ask,
  at,
  CONVERT,
  DETAIL_FIELDS,
  detailed,
  DriveFileDetails,
  fileAt,
  FOLDER,
  FORM,
  note,
  ONLY_MINE,
  refuse,
  SPREADSHEET,
} from "./drive.ts";
import { service } from "./service.ts";

type Account = string | undefined;

const Seen = Schema.Struct({
  driveId: Schema.optionalKey(Schema.String),
  mimeType: Schema.String,
  name: Schema.String,
  ownedByMe: Schema.optionalKey(Schema.Boolean),
  shared: Schema.optionalKey(Schema.Boolean),
  size: Schema.optionalKey(Schema.String),
});
const seenAt = (account: Account, id: string) =>
  ask(Seen, {
    account,
    method: "GET",
    ...fileAt(id),
    query: {
      fields: "driveId,mimeType,name,ownedByMe,shared,size",
      supportsAllDrives: true,
    },
  });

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
    const { base64 } = yield* service.download({
      account,
      method: "GET",
      ...fileAt(from.id),
      query: { alt: "media", supportsAllDrives: true },
    });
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
    const into = yield* seenAt(account, folder.id);
    if (into.mimeType !== FOLDER || into.name !== folder.name) {
      return yield* refuse(
        409,
        `Drive has no folder of the name approved at ${folder.id} (read it with google-drive::files::get)`
      );
    }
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
        to_shared: into.driveId !== undefined || into.shared !== false,
      },
    });
    return detailed(made);
  })
);

/** Characters nobody sees, that turn the direction of what follows them, or that end its line. */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cc}\u2028\u2029\u2800]/gu;
const escaped = (words: string) =>
  JSON.stringify(words).replaceAll(
    UNSEEN,
    (unseen) => `\\u${unseen.codePointAt(0)?.toString(16).padStart(4, "0")}`
  );
const characters = new Intl.Segmenter("en", { granularity: "grapheme" });
/** As many of these characters as fit in `most` as the line shows them. */
const fitting = (all: readonly string[], most: number) => {
  let length = 0;
  const past = all.findIndex((each) => {
    length += escaped(each).length - 2;
    return length > most;
  });
  return past === -1 ? all : all.slice(0, past);
};
/** A name in quotes, cut in its middle: how it begins and its ending both say what it is. */
const quoted = (name: string, most = 30) => {
  if (escaped(name).length <= most + 2) {
    return escaped(name);
  }
  const all = Array.from(characters.segment(name), ({ segment }) => segment);
  const start = fitting(all, most / 2).join("");
  const end = fitting(all.toReversed(), most / 2)
    .toReversed()
    .join("");
  return escaped(`${start}…${end}`);
};

const UNITS = ["bytes", "KB", "MB", "GB", "TB"];
const sized = (size: string | null) => {
  if (size === null) {
    return "size unknown";
  }
  const bytes = Number(size);
  const unit = Math.min(
    Math.floor(Math.log10(Math.max(bytes, 1)) / 3),
    UNITS.length - 1
  );
  return `${unit === 0 ? bytes : (bytes / 1000 ** unit).toFixed(1)} ${UNITS[unit]}`;
};

const KINDS = new Map([
  [CONVERT.document, "a Google Doc"],
  [CONVERT.presentation, "Google Slides"],
  [FORM, "a Google Form"],
  [SPREADSHEET, "a Google Sheet"],
]);
/** What a file is: Google's own by name, any other by the end of its type. */
const kind = ({ mime_type, size }: NamedFile) =>
  KINDS.get(mime_type) ?? `${escaped(mime_type.slice(-24))}, ${sized(size)}`;
const inAccount = (account: Account) =>
  account === undefined ? "" : ` (account ${quoted(account, 16)})`;

// The names come first and are kept short: the gate cuts a long line at its end.
export const describeReplaceLive = implementDescription(
  describeReplace,
  ({ account, file, from }: typeof replaceFile.input.Type) =>
    `Google Drive${inAccount(account)}: replace the content of ${quoted(file.name)} with ${quoted(from.name)} (${kind(from)}), for everyone who can open it`
);

/** What a copy brings along that its name does not say. */
const alongWith = (input: typeof copyAnyFile.input.Type) => {
  if (input.convert_to === "spreadsheet") {
    return ", made a Google Sheet whose formulas may fetch addresses";
  }
  if (input.convert_to !== undefined) {
    return `, made ${KINDS.get(CONVERT[input.convert_to])}`;
  }
  if (input.file.mime_type === SPREADSHEET) {
    return ", with the form it collects answers from, if any";
  }
  return input.file.mime_type === FORM
    ? ", which may take answers at once"
    : "";
};
// What it brings along comes before the names of the copy and the folder, so no cut takes it off.
export const describeCopyAnyLive = implementDescription(
  describeCopyAny,
  (input: typeof copyAnyFile.input.Type) =>
    `Google Drive${inAccount(input.account)}: copy ${quoted(input.file.name)} (${kind(input.file)}${alongWith(input)})${input.new_name === undefined ? "" : ` as ${quoted(input.new_name)}`} into ${quoted(input.folder.name)}, for everyone in that folder`
);

export const askedHandlers = [
  replaceFileLive,
  copyAnyFileLive,
  describeReplaceLive,
  describeCopyAnyLive,
] as const;
