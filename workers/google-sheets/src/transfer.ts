import { given, ServiceRefused, UnexpectedAnswer } from "connect/service";
// Downloading a spreadsheet as a file and making one from a file: each through the google-drive
// worker, which holds Drive's origin and scopes. What google-drive cannot do yet fails with
// NotOffered, naming the route.
import { Effect } from "effect";
import { downloadFile, readFile, uploadFile } from "google-drive/contracts";
import { driveChangeAccount, driveChangedRoute } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import {
  exportSpreadsheet,
  importSpreadsheet,
  NotOffered,
} from "./contracts.ts";
import { drive, GOOGLE_SHEET, theSpreadsheet } from "./drive.ts";
import { service } from "./service.ts";

/** A file name safe to save: no slashes, and the format's extension. */
const fileName = (name: string, extension: string) => {
  const safe = name.replaceAll(/[/\\]/gu, "-");
  return safe.toLowerCase().endsWith(extension) ? safe : `${safe}${extension}`;
};

// The most a CSV export holds: google-drive::files::read's own ceiling.
const MOST_TEXT = 2_000_000;

// What google-drive's download does not export yet, though Drive's files.export offers it.
const DRIVE_EXPORTS = {
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  tsv: "text/tab-separated-values",
  zip: "application/zip",
} as const;

const firstTabCsv = (
  file: { readonly account?: string; readonly id: string },
  name: string
) =>
  Effect.gen(function* csv() {
    const read = yield* drive(readFile, { ...file, max_chars: MOST_TEXT }).pipe(
      Effect.catchTag("NotText", ({ mime_type }) =>
        Effect.fail(
          new ServiceRefused({
            reason: `Drive reads ${mime_type} as no text`,
            service: "Google Drive",
            status: 400,
          })
        )
      )
    );
    if (read.truncated) {
      return yield* new ServiceRefused({
        reason: `the first tab is longer than the ${MOST_TEXT} characters a CSV export holds`,
        service: "Google Sheets export",
        status: 413,
      });
    }
    const log = yield* EvlogLogger;
    log.set({ "google-sheets": { file_changed: read.blanked === true } });
    const plain = read.format === "text";
    return {
      ...given({ blanked: read.blanked, left_out: read.left_out }),
      base64: Buffer.from(read.text, "utf-8").toString("base64"),
      content_type: plain
        ? "text/plain; charset=utf-8"
        : "text/csv; charset=utf-8",
      file_name: fileName(name, plain ? ".txt" : ".csv"),
    };
  });

export const exportSpreadsheetLive = implement(exportSpreadsheet, (input) =>
  Effect.gen(function* exported() {
    const log = yield* EvlogLogger;
    log.set({ "google-sheets": { format: input.format } });
    if (input.sheet_id !== undefined) {
      return yield* new NotOffered({
        capability: "downloading one tab",
        reason:
          "Drive's export covers the whole spreadsheet (csv and tsv its first tab); one tab, and print settings, need Google's export address on docs.google.com, an origin google-sheets is not registered for.",
        route:
          "Google's export address (docs.google.com/spreadsheets/d/<id>/export?format=…&gid=<tab>) as a second origin on connect.",
      });
    }
    if (
      input.format === "ods" ||
      input.format === "tsv" ||
      input.format === "zip"
    ) {
      return yield* new NotOffered({
        capability: `downloading as ${input.format}`,
        reason: `google-drive's download exports Google files as PDF or Office only; Drive's files.export offers ${DRIVE_EXPORTS[input.format]}.`,
        route: `google-drive::files::download, once it takes ${DRIVE_EXPORTS[input.format]}.`,
      });
    }
    const { details, file } = yield* theSpreadsheet(input);
    if (input.format === "csv") {
      return yield* firstTabCsv(file, details.name);
    }
    const downloaded = yield* drive(downloadFile, {
      ...file,
      as: input.format === "xlsx" ? "office" : "pdf",
    }).pipe(
      // Asked for the whole file, never a range: WholeOnly cannot come back.
      Effect.catchTag("WholeOnly", Effect.die),
      Effect.catchTag("NotDownloadable", ({ mime_type }) =>
        Effect.fail(
          new ServiceRefused({
            reason: `Drive has no download for ${mime_type}`,
            service: "Google Drive",
            status: 400,
          })
        )
      )
    );
    log.set({
      "google-sheets": { file_changed: downloaded.blanked === true },
    });
    return {
      ...given({ blanked: downloaded.blanked }),
      base64: downloaded.base64,
      content_type: downloaded.mime_type,
      file_name: fileName(downloaded.name, `.${input.format}`),
    };
  })
);

export const importSpreadsheetLive = implement(importSpreadsheet, (input) =>
  Effect.gen(function* imported() {
    const { account } = yield* driveChangeAccount(service, input.account);
    if (input.into !== undefined) {
      // The spreadsheet named must be one, before saying what is missing for it.
      yield* theSpreadsheet({
        account,
        spreadsheet_id: input.into.spreadsheet_id,
      }).pipe(Effect.catchTags(driveChangedRoute));
      return yield* new NotOffered({
        capability: "importing into an existing spreadsheet",
        reason:
          "Drive converts a file into a new spreadsheet only; putting it into an existing one is the Import dialog's.",
        route:
          "google-sheets::spreadsheets::import into a new spreadsheet, then its tab copied in with google-sheets::tabs::copy-any, which asks the person (or its values with google-sheets::values::update), and the new one trashed.",
      });
    }
    const made = yield* drive(uploadFile, {
      account,
      base64: input.base64,
      content_type: input.content_type,
      convert_to: "spreadsheet",
      name: input.title ?? "Imported spreadsheet",
      ...(input.folder_id === undefined ? {} : { parent_id: input.folder_id }),
    });
    const log = yield* EvlogLogger;
    log.set({ "google-sheets": { made: made.id } });
    if (made.mime_type !== GOOGLE_SHEET) {
      // The file was made all the same: say which, so it is not uploaded twice.
      return yield* new UnexpectedAnswer({
        reason: `Drive stored the upload as ${made.mime_type} (file ${made.id}) instead of converting it to a Google Sheet`,
        service: "Google Drive",
      });
    }
    return {
      spreadsheet_id: made.id,
      url:
        made.web_link ??
        `https://docs.google.com/spreadsheets/d/${encodeURIComponent(made.id)}/edit`,
    };
  })
);

export const transferHandlers = [
  exportSpreadsheetLive,
  importSpreadsheetLive,
] as const;
