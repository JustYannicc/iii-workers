// One account's files: a page of them, what is known about one, and one read as text.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { getFile, listFiles, NotText, readFile } from "./contracts.ts";
import {
  ask,
  below,
  DETAIL_FIELDS,
  detailed,
  DriveFile,
  DriveFileDetails,
  FILE_FIELDS,
  fileAt,
  listPage,
  ORDERS,
  shaped,
  SHORTCUT,
} from "./drive.ts";
import { fileIdOf } from "./links.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

// Google's own formats are exported in the closest text format Drive offers:
// https://developers.google.com/workspace/drive/api/guides/ref-export-formats
const EXPORTS: Readonly<
  Record<string, { mime: string; format: "markdown" | "csv" | "text" }>
> = {
  "application/vnd.google-apps.document": {
    format: "markdown",
    mime: "text/markdown",
  },
  "application/vnd.google-apps.presentation": {
    format: "text",
    mime: "text/plain",
  },
  // Drive exports the first sheet only.
  "application/vnd.google-apps.spreadsheet": {
    format: "csv",
    mime: "text/csv",
  },
};

// A file that is already text is downloaded as it is, and named by its own type.
const formatOf = (mime: string) => {
  if (mime === "text/markdown") {
    return "markdown";
  }
  return mime === "text/csv" ? "csv" : "text";
};

/** UTF-16 units the character at `at` takes: two beyond the first plane, such as an emoji. */
const widthAt = (text: string, at: number) =>
  (text.codePointAt(at) ?? 0) > 0xff_ff ? 2 : 1;

/**
 * The first `most` characters, never half of one that takes two, and always at least one whole
 * character: a part that kept nothing would hand back the same next_char for ever.
 */
const cut = (text: string, most: number) => {
  // A character that takes two and starts at the last place kept goes to the next part.
  const end = widthAt(text, most - 1) === 2 ? most - 1 : most;
  return text.slice(0, Math.max(end, widthAt(text, 0)));
};

const isText = (mime: string) =>
  mime.startsWith("text/") ||
  ["application/json", "application/xml", "application/javascript"].includes(
    mime
  );

export const listFilesLive = implement(listFiles, (input) =>
  Effect.gen(function* list() {
    const page = yield* listPage(input.account, {
      order: input.order === undefined ? undefined : ORDERS[input.order],
      q: input.query,
      size: input.limit ?? 20,
      token: input.page_token,
    });
    const log = yield* EvlogLogger;
    log.set({
      files: {
        count: page.files.length,
        incomplete: page.incompleteSearch === true,
      },
    });
    return {
      files: page.files.map(shaped),
      incomplete: page.incompleteSearch === true,
      next_page_token: page.nextPageToken ?? null,
    };
  })
);

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get
const metadata = (account: string | undefined, id: string) =>
  service
    .send({
      account,
      method: "GET",
      ...fileAt(id),
      query: { fields: FILE_FIELDS, supportsAllDrives: true },
    })
    .pipe(service.as(DriveFile));

export const getFileLive = implement(getFile, ({ account, id }) =>
  ask(DriveFileDetails, {
    account,
    method: "GET",
    ...fileAt(id),
    query: { fields: DETAIL_FIELDS, supportsAllDrives: true },
  }).pipe(Effect.map(detailed))
);

export const readFileLive = implement(readFile, (input) =>
  Effect.gen(function* read() {
    const log = yield* EvlogLogger;
    const { account } = input;
    // The contract only lets through an id or a link with one in it.
    const id = fileIdOf(input.id) ?? input.id;
    const found = yield* metadata(account, id);
    const target = found.shortcutDetails?.targetId;
    const file =
      found.mimeType === SHORTCUT && target !== undefined
        ? yield* metadata(account, target)
        : found;
    log.set({
      file: {
        id: file.id,
        link: id !== input.id,
        mime_type: file.mimeType,
        shortcut: file !== found,
      },
    });
    const exported = EXPORTS[file.mimeType];
    if (exported === undefined && !isText(file.mimeType)) {
      return yield* new NotText({
        mime_type: file.mimeType,
        web_link: file.webViewLink ?? null,
      });
    }
    // Downloaded with files.get and alt=media, or exported:
    // https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get
    // https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export
    const body = yield* service.send({
      account,
      method: "GET",
      ...(exported === undefined
        ? {
            ...fileAt(file.id),
            query: { alt: "media", supportsAllDrives: true },
          }
        : {
            ...below(fileAt(file.id), "/export"),
            query: { mimeType: exported.mime },
          }),
    });
    // Connect parses a JSON file; it is text all the same.
    const text = typeof body === "string" ? body : JSON.stringify(body ?? "");
    // An answer goes to whoever called, an agent's turn included: never more than the person's
    // setting, whatever the caller asks for. The rest comes in further parts.
    const { maxChars } = yield* settings.get;
    const most = Math.min(input.max_chars ?? maxChars, maxChars);
    const from = Math.min(input.from_char ?? 0, text.length);
    const rest = text.slice(from);
    const part = rest.length > most ? cut(rest, most) : rest;
    const end = from + part.length;
    const truncated = end < text.length;
    log.set({ file: { chars: text.length, from, truncated } });
    return {
      format: exported?.format ?? formatOf(file.mimeType),
      id: file.id,
      mime_type: file.mimeType,
      name: file.name,
      next_char: truncated ? end : null,
      text: part,
      truncated,
    };
  })
);
