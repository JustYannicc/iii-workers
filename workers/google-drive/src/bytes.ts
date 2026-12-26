// Files as bytes through connect: download (Google files exported), upload (one multipart request,
// so a new file never exists without its name), earlier versions. Names and bytes never go on the
// wide event; ids, types and sizes do.
import { randomUUID } from "node:crypto";

import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { theFileNow } from "./as-read.ts";
import {
  downloadFile,
  downloadRevision,
  NotDownloadable,
  NotOffered,
  restoreRevision,
  uploadFile,
  WholeOnly,
} from "./contracts.ts";
import {
  ask,
  below,
  CONVERT,
  COPY_THERE,
  DETAIL_FIELDS,
  detailed,
  DriveFile,
  DriveFileDetails,
  FILE_FIELDS,
  fileAt,
  note,
  notShared,
  ONLY_MINE,
  refuse,
  SHORTCUT,
} from "./drive.ts";
import { fileIdOf } from "./links.ts";
import { partOf, rangeHeader } from "./parts.ts";
import { theVersionNow } from "./revisions.ts";
import { service } from "./service.ts";
import { isPlainTable } from "./table-text.ts";
import { EXCEL, plainWorkbook } from "./workbook.ts";

const GOOGLE = "application/vnd.google-apps.";
const PDF = "application/pdf";
const OFFICE = {
  doc: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  sheet: EXCEL,
  slides:
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

// What each Google format is exported as, by what the caller asked for; DEFAULT_AS and then
// pdf when the caller asks for none, or for one the format has not.
// https://developers.google.com/workspace/drive/api/guides/ref-export-formats
const EXPORTS: Readonly<
  Record<string, Readonly<Partial<Record<"pdf" | "office" | "png", string>>>>
> = {
  [`${GOOGLE}document`]: { office: OFFICE.doc, pdf: PDF },
  [`${GOOGLE}drawing`]: { pdf: PDF, png: "image/png" },
  [`${GOOGLE}presentation`]: { office: OFFICE.slides, pdf: PDF },
  [`${GOOGLE}spreadsheet`]: { office: OFFICE.sheet, pdf: PDF },
};
const DEFAULT_AS: Readonly<Record<string, "pdf" | "office">> = {
  [`${GOOGLE}spreadsheet`]: "office",
};

const exportOf = (
  mime: string,
  as: "pdf" | "office" | "png" | undefined
): string | undefined => {
  const formats = EXPORTS[mime] ?? {};
  return formats[as ?? DEFAULT_AS[mime] ?? "pdf"] ?? formats.pdf;
};

const metadata = (account: string | undefined, id: string) =>
  ask(DriveFile, {
    account,
    method: "GET",
    ...fileAt(id),
    query: { fields: FILE_FIELDS, supportsAllDrives: true },
  });

const sizeOf = (base64: string) => Buffer.byteLength(base64, "base64");

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get (alt=media)
// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export
export const downloadFileLive = implement(downloadFile, (input) =>
  Effect.gen(function* download() {
    const { account } = input;
    const id = fileIdOf(input.id) ?? input.id;
    const found = yield* metadata(account, id);
    const target = found.shortcutDetails?.targetId;
    const file =
      found.mimeType === SHORTCUT && target !== undefined
        ? yield* metadata(account, target)
        : found;
    const exportAs = exportOf(file.mimeType, input.as);
    if (exportAs === undefined && file.mimeType.startsWith(GOOGLE)) {
      return yield* new NotDownloadable({ mime_type: file.mimeType });
    }
    const { range } = input;
    if (range !== undefined && exportAs !== undefined) {
      return yield* new WholeOnly({ mime_type: file.mimeType });
    }
    const asked = {
      account,
      method: "GET" as const,
      ...(exportAs === undefined
        ? {
            ...fileAt(file.id),
            query: { alt: "media", supportsAllDrives: true },
          }
        : {
            ...below(fileAt(file.id), "/export"),
            query: { mimeType: exportAs },
          }),
    };
    if (range !== undefined) {
      const part = yield* service
        .download({ ...asked, headers: rangeHeader(range) })
        .pipe(
          Effect.tap(({ blanked }) =>
            note({ file: { file_changed: blanked === true, id: file.id } })
          ),
          Effect.flatMap((answer) => partOf(range, answer))
        );
      yield* note({
        file: {
          id: file.id,
          mime_type: file.mimeType,
          part: { offset: part.offset, size: part.size },
        },
      });
      return {
        base64: part.base64,
        id: file.id,
        mime_type: file.mimeType,
        name: file.name,
        part: { offset: part.offset, total: part.total },
        size: part.size,
      };
    }
    const downloaded = yield* service.download(asked);
    const size = sizeOf(downloaded.base64);
    yield* note({
      file: {
        exported: exportAs !== undefined,
        file_changed: downloaded.blanked === true,
        id: file.id,
        mime_type: file.mimeType,
        size,
      },
    });
    return {
      ...given({ blanked: downloaded.blanked }),
      base64: downloaded.base64,
      id: file.id,
      // Drive's own word for the type; a download's header may add a charset to it.
      mime_type: exportAs ?? file.mimeType,
      name: file.name,
      size,
    };
  })
);

/** One multipart/related body: the file's metadata as JSON, then its bytes. */
const multipart = (
  metadataJson: string,
  contentType: string,
  base64: string
) => {
  const boundary = `drive-${randomUUID()}`;
  const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`;
  return {
    base64: Buffer.concat([
      Buffer.from(head, "utf-8"),
      Buffer.from(base64, "base64"),
      Buffer.from(`\r\n--${boundary}--`, "utf-8"),
    ]).toString("base64"),
    content_type: `multipart/related; boundary=${boundary}`,
  };
};

type Bytes = Pick<typeof uploadFile.input.Type, "base64" | "content_type">;

/**
 * What may become a Google Sheet without asking: a table, or an Excel workbook, whose formulas stay
 * inside it, as the bytes to send; undefined for any other file.
 */
const plainSheet = Effect.fn("google-drive.plainSheet")(function* plainSheet({
  base64,
  content_type,
}: Bytes) {
  if (isPlainTable(content_type, base64)) {
    // What was looked through as UTF-8 is read as that, not as what Drive guesses.
    return {
      base64,
      content_type: `${content_type.split(";")[0]}; charset=utf-8`,
    };
  }
  const workbook =
    content_type.toLowerCase() === EXCEL
      ? yield* plainWorkbook(base64)
      : undefined;
  return workbook === undefined
    ? undefined
    : { base64: workbook, content_type: EXCEL };
});

/**
 * Fails for what only the person may let happen: google-drive::files::upload is for the rest.
 * Answers the bytes to send.
 */
const onlyNewAndOwn = (input: typeof uploadFile.input.Type) =>
  Effect.gen(function* newAndOwn() {
    if (input.replace_id !== undefined) {
      return yield* refuse(
        403,
        "a new version goes to everyone who can open the file: upload the content as a file of its own, then use google-drive::files::replace, which needs the person's approval"
      );
    }
    // Drive imports a file by its type, so this would convert it past convert_to.
    if (input.content_type.toLowerCase().startsWith(GOOGLE)) {
      return yield* refuse(
        400,
        "content_type says what the bytes are, never one of Google's own types: convert_to makes it a Google Doc, Sheet or Slides"
      );
    }
    const plain =
      input.convert_to === "spreadsheet" ? yield* plainSheet(input) : input;
    if (plain === undefined) {
      return yield* refuse(
        403,
        "something in the file may fetch an address once it is a Google Sheet, such as a formula with IMAGE, or it could not be read through: upload the file as it is, without convert_to, then make it a Sheet with google-drive::files::copy-any, which needs the person's approval"
      );
    }
    if (input.parent_id !== undefined) {
      yield* notShared(input.account, input.parent_id, COPY_THERE);
    }
    return plain;
  });

// https://developers.google.com/workspace/drive/api/guides/manage-uploads#multipart
export const uploadFileLive = implement(uploadFile, (input) =>
  Effect.gen(function* upload() {
    const { base64, content_type } = yield* onlyNewAndOwn(input);
    const meta = given({
      description: input.description,
      mimeType:
        input.convert_to === undefined ? undefined : CONVERT[input.convert_to],
      name: input.name,
      parents: input.parent_id === undefined ? undefined : [input.parent_id],
    });
    const uploaded = yield* ask(DriveFileDetails, {
      account: input.account,
      bytes: multipart(JSON.stringify(meta), content_type, base64),
      method: "POST",
      path: "/upload/drive/v3/files",
      query: {
        fields: DETAIL_FIELDS,
        ...ONLY_MINE,
        supportsAllDrives: true,
        uploadType: "multipart",
      },
    });
    yield* note({
      file: {
        converted: input.convert_to ?? null,
        id: uploaded.id,
        size: sizeOf(base64),
      },
    });
    return detailed(uploaded);
  })
);

/** Bytes as a file's newest version, where the file is; Drive keeps the versions before. */
export const newVersion = (
  account: string | undefined,
  id: string,
  bytes: { readonly base64: string; readonly content_type: string }
) =>
  ask(DriveFileDetails, {
    account,
    bytes,
    method: "PATCH",
    params: { id },
    path: "/upload/drive/v3/files/{id}",
    query: {
      fields: DETAIL_FIELDS,
      supportsAllDrives: true,
      uploadType: "media",
    },
  });

// https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/get
const Revision = Schema.Struct({
  id: Schema.String,
  mimeType: Schema.String,
  size: Schema.optionalKey(Schema.String),
});

const revisionBytes = (
  account: string | undefined,
  fileId: string,
  id: string,
  redirects?: "none"
) =>
  Effect.gen(function* bytes() {
    const revision = yield* ask(Revision, {
      account,
      method: "GET",
      ...below(fileAt(fileId), "/revisions/{revision}", { revision: id }),
      query: { fields: "id,mimeType,size" },
    });
    if (revision.mimeType.startsWith(GOOGLE)) {
      return yield* new NotDownloadable({ mime_type: revision.mimeType });
    }
    const downloaded = yield* service.download({
      account,
      method: "GET",
      ...below(fileAt(fileId), "/revisions/{revision}", { revision: id }),
      query: { alt: "media" },
      redirects,
    });
    return { downloaded, revision };
  });

/** An old version's bytes, exactly as Drive itself answers them, or nothing is uploaded. */
const wholeRevision = Effect.fnUntraced(function* wholeRevision(
  input: typeof restoreRevision.input.Type
) {
  const got = yield* revisionBytes(
    input.account,
    input.file_id,
    input.id,
    "none"
  );
  const { downloaded, revision } = got;
  const sized = String(sizeOf(downloaded.base64));
  const changed =
    downloaded.blanked === true ||
    (revision.size !== undefined && revision.size !== sized);
  yield* note({
    revision: { file_changed: changed, file_id: input.file_id, id: input.id },
  });
  if (changed) {
    // Drive's own page restores only Google's formats, which never come this far.
    return yield* refuse(
      409,
      "the version did not come byte for byte as Drive has it (a person can download that version in Drive, under Manage versions, and upload it there as a new version)"
    );
  }
  return got;
});

export const downloadRevisionLive = implement(downloadRevision, (input) =>
  Effect.gen(function* download() {
    const file = yield* metadata(input.account, input.file_id);
    const { downloaded, revision } = yield* revisionBytes(
      input.account,
      input.file_id,
      input.id
    );
    const { base64, blanked } = downloaded;
    const size = sizeOf(base64);
    yield* note({
      revision: {
        file_changed: blanked === true,
        file_id: input.file_id,
        id: input.id,
        size,
      },
    });
    return {
      ...given({ blanked }),
      base64,
      id: input.id,
      mime_type: revision.mimeType,
      name: file.name,
      size,
    };
  })
);

// Uploading an old version's bytes as the newest: Drive keeps the versions in between.
export const restoreRevisionLive = implement(restoreRevision, (input) =>
  Effect.gen(function* restore() {
    yield* requirePersonApproval(restoreRevision);
    const file = yield* theFileNow(input);
    yield* theVersionNow(input);
    if (file.mimeType.startsWith(GOOGLE)) {
      return yield* new NotOffered({
        capability: `Restoring a version of ${file.mimeType}`,
        reason:
          "Google's API cannot restore a version of a Google file (Doc, Sheet, Slides, Drawing), and shortcuts, folders and forms have no versions of bytes.",
        route:
          "iii's browser worker on the file's version history, in a browser profile where the account is signed in.",
      });
    }
    const { downloaded, revision } = yield* wholeRevision(input).pipe(
      Effect.catchTag("NotDownloadable", (failure) =>
        Effect.fail(
          new NotOffered({
            capability: "Restoring this version",
            reason: `the version is ${failure.mime_type}, which has no bytes to upload again.`,
            route: "iii's browser worker on the file's version history.",
          })
        )
      )
    );
    const restored = yield* newVersion(input.account, input.file_id, {
      base64: downloaded.base64,
      content_type: revision.mimeType,
    });
    yield* note({
      revision: { file_id: input.file_id, id: input.id, restored: true },
    });
    return detailed(restored);
  })
);
