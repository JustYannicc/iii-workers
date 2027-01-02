import { given, ServiceRefused } from "connect/service";
// The handlers of a presentation as a file in Drive: each checks the file is a Google Slides
// presentation, then calls the google-drive worker's function and answers in this worker's words.
import { Effect } from "effect";
import {
  copyFile,
  downloadFile,
  readFile,
  updateFile,
} from "google-drive/contracts";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";

import {
  copyPresentation,
  exportPresentation,
  NeedsAnotherRoute,
  renamePresentation,
  describeSharePresentation,
  sharePresentation,
  trashPresentation,
} from "./contracts.ts";
import { drive, presentationForChange, thePresentation } from "./drive.ts";

/** A file name safe to save: no slashes, and the format's extension. */
const fileName = (name: string, extension: string) => {
  const safe = name.replaceAll(/[/\\]/gu, "-");
  return safe.toLowerCase().endsWith(extension) ? safe : `${safe}${extension}`;
};

const editLink = (id: string) =>
  `https://docs.google.com/presentation/d/${encodeURIComponent(id)}/edit`;

export const renamePresentationLive = implement(renamePresentation, (input) =>
  Effect.gen(function* rename() {
    const { details, file } = yield* presentationForChange(input);
    const changed = yield* drive(updateFile, { ...file, name: input.title });
    return {
      before: { title: details.name },
      presentation_id: changed.id,
      title: changed.name,
    };
  })
);

export const copyPresentationLive = implement(copyPresentation, (input) =>
  Effect.gen(function* copy() {
    const { file } = yield* presentationForChange(input);
    const made = yield* drive(copyFile, {
      ...file,
      ...(input.title === undefined ? {} : { name: input.title }),
      ...(input.folder_id === undefined ? {} : { parent_id: input.folder_id }),
    });
    return {
      edit_link: made.web_link ?? editLink(made.id),
      presentation_id: made.id,
    };
  })
);

export const trashPresentationLive = implement(trashPresentation, (input) =>
  Effect.gen(function* trash() {
    const { file } = yield* presentationForChange(input);
    const changed = yield* drive(updateFile, {
      ...file,
      trashed: input.restore !== true,
    });
    return {
      presentation_id: changed.id,
      restorable_until: changed.restorable_until,
      trashed: changed.trashed,
    };
  })
);

export const sharePresentationLive = implement(
  sharePresentation,
  refusing(
    sharePresentation,
    () =>
      new NeedsAnotherRoute({
        capability: "sharing",
        route: "google-drive::permissions::create, which asks the person",
      })
  )
);
export const describeSharePresentationLive = implementDescription(
  describeSharePresentation,
  describeSharePresentation.line
);

// The most a plain-text export holds: google-drive::files::read's own ceiling.
const MOST_TEXT = 2_000_000;

const textExport = (
  file: { readonly account?: string; readonly id: string },
  name: string
) =>
  Effect.gen(function* text() {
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
        reason: `the presentation's text is longer than the ${MOST_TEXT} characters a text export holds`,
        service: "Google Slides export",
        status: 413,
      });
    }
    const log = yield* EvlogLogger;
    log.set({ "google-slides": { file_changed: read.blanked === true } });
    return {
      ...given({ blanked: read.blanked, left_out: read.left_out }),
      base64: Buffer.from(read.text, "utf-8").toString("base64"),
      content_type: "text/plain; charset=utf-8",
      file_name: fileName(name, ".txt"),
    };
  });

export const exportPresentationLive = implement(exportPresentation, (input) =>
  Effect.gen(function* exported() {
    const { details, file } = yield* thePresentation(input);
    if (input.format === "odp") {
      return yield* new NeedsAnotherRoute({
        capability: "downloading a presentation as ODP",
        route:
          "google-drive::files::download, once it exports OpenDocument (Drive's files.export offers application/vnd.oasis.opendocument.presentation)",
      });
    }
    if (input.format === "txt") {
      return yield* textExport(file, details.name);
    }
    const downloaded = yield* drive(downloadFile, {
      ...file,
      as: input.format === "pptx" ? "office" : "pdf",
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
    const extension = input.format === "pptx" ? ".pptx" : ".pdf";
    const log = yield* EvlogLogger;
    log.set({
      "google-slides": { file_changed: downloaded.blanked === true },
    });
    return {
      ...given({ blanked: downloaded.blanked }),
      base64: downloaded.base64,
      content_type: downloaded.mime_type,
      // Drive names an exported Google file as the file, without the format's extension.
      file_name: fileName(downloaded.name, extension),
    };
  })
);

export const fileHandlers = [
  renamePresentationLive,
  copyPresentationLive,
  trashPresentationLive,
  sharePresentationLive,
  describeSharePresentationLive,
  exportPresentationLive,
] as const;
