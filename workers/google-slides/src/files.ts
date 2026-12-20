import { ServiceRefused } from "connect/service";
// The handlers of a presentation as a file in Drive: each checks the file is a Google Slides
// presentation, then calls the google-drive worker's function and answers in this worker's words.
import { Effect } from "effect";
import {
  copyFile,
  createPermission,
  downloadFile,
  readFile,
  updateFile,
} from "google-drive/contracts";
import { implement } from "iii-effect";

import {
  copyPresentation,
  exportPresentation,
  NeedsAnotherRoute,
  renamePresentation,
  sharePresentation,
  trashPresentation,
} from "./contracts.ts";
import { drive, thePresentation } from "./drive.ts";

/** A file name safe to save: no slashes, and the format's extension. */
const fileName = (name: string, extension: string) => {
  const safe = name.replaceAll(/[/\\]/gu, "-");
  return safe.toLowerCase().endsWith(extension) ? safe : `${safe}${extension}`;
};

const editLink = (id: string) =>
  `https://docs.google.com/presentation/d/${encodeURIComponent(id)}/edit`;

export const renamePresentationLive = implement(renamePresentation, (input) =>
  Effect.gen(function* rename() {
    const { file } = yield* thePresentation(input);
    const changed = yield* drive(updateFile, { ...file, name: input.title });
    return { presentation_id: changed.id, title: changed.name };
  })
);

export const copyPresentationLive = implement(copyPresentation, (input) =>
  Effect.gen(function* copy() {
    const { file } = yield* thePresentation(input);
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
    const { file } = yield* thePresentation(input);
    const changed = yield* drive(updateFile, {
      ...file,
      trashed: input.restore !== true,
    });
    return { presentation_id: changed.id, trashed: changed.trashed };
  })
);

const ROLES = {
  commenter: "commenter",
  editor: "writer",
  viewer: "reader",
} as const;

export const sharePresentationLive = implement(sharePresentation, (input) =>
  Effect.gen(function* share() {
    const { file } = yield* thePresentation(input);
    const permission = yield* drive(createPermission, {
      account: file.account,
      file_id: file.id,
      role: ROLES[input.role],
      type: input.type,
      ...(input.email === undefined ? {} : { email: input.email }),
      ...(input.domain === undefined ? {} : { domain: input.domain }),
      ...(input.message === undefined ? {} : { message: input.message }),
      ...(input.notify === undefined ? {} : { notify: input.notify }),
    });
    return { permission_id: permission.id };
  })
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
    return {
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
    return {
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
  exportPresentationLive,
] as const;
