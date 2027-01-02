// The handlers of a Google Doc's versions, sharing, approvals and downloads: each calls the
// google-drive worker's function and answers in this worker's words.
import { given } from "connect/service";
import { Effect } from "effect";
import { downloadFile, listRevisions, readFile } from "google-drive/contracts";
import { fitting, MOST_BYTES } from "google-suite/answer-size";
import { EvlogLogger, implement } from "iii-effect";
import { refusing } from "person-approval";

import { drive, notADoc, theDocument } from "./drive.ts";
import { NotOffered } from "./fields.ts";
import {
  exportDocument,
  listVersions,
  publishDocument,
  requestApproval,
  shareDocument,
} from "./files.ts";
import { settings } from "./settings.ts";

export const listVersionsLive = implement(listVersions, (input) =>
  Effect.gen(function* versions() {
    const { file } = yield* theDocument(input);
    const page = yield* drive(listRevisions, {
      account: file.account,
      ...(input.page_token === undefined
        ? {}
        : { page_token: input.page_token }),
      file_id: input.document_id,
    });
    return {
      next_page_token: page.next_page_token,
      versions: page.revisions.map((revision) => ({
        modified_at: revision.modified_at,
        modified_by:
          revision.modified_by?.name ?? revision.modified_by?.email ?? null,
        published: revision.published,
        revision_id: revision.id,
      })),
    };
  })
);

/** Why Docs leaves it to Drive, and which of its functions does it. */
const inDrive = (capability: string, id: string) =>
  new NotOffered({
    capability,
    planned_route: id,
    reason: `${id} does it, and asks the person once for exactly that call.`,
  });

export const publishDocumentLive = implement(
  publishDocument,
  refusing(publishDocument, () =>
    inDrive("Publish to web", "google-drive::revisions::update-any")
  )
);

export const shareDocumentLive = implement(
  shareDocument,
  refusing(shareDocument, () =>
    inDrive("Share", "google-drive::permissions::create")
  )
);

export const requestApprovalLive = implement(
  requestApproval,
  refusing(requestApproval, () =>
    inDrive("File > Approvals", "google-drive::approvals::start")
  )
);

const CONTENT_TYPES = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
} as const;

export const exportDocumentLive = implement(exportDocument, (input) =>
  Effect.gen(function* download() {
    const { file } = yield* theDocument(input);
    const log = yield* EvlogLogger;
    if (input.format === "md") {
      const { textMaxChars } = yield* settings.get;
      const read = yield* drive(readFile, {
        ...file,
        ...given({ from_char: input.from_char }),
        max_chars: textMaxChars,
      }).pipe(
        Effect.catchTag("NotText", ({ mime_type }) =>
          Effect.fail(notADoc(mime_type))
        )
      );
      log.set({ drive: { file_changed: read.blanked === true } });
      // Drive cuts by characters, which says little of what they take in an answer.
      const end = fitting(read.text, read.text.length, MOST_BYTES);
      const isCut = end < read.text.length;
      return {
        ...given({ blanked: read.blanked, left_out: read.left_out }),
        base64: null,
        content_type: read.format === "text" ? "text/plain" : "text/markdown",
        next_char: isCut ? (input.from_char ?? 0) + end : read.next_char,
        text: read.text.slice(0, end),
        truncated: isCut || read.truncated,
      };
    }
    if (input.format === "pdf" || input.format === "docx") {
      const got = yield* drive(downloadFile, {
        ...file,
        as: input.format === "pdf" ? "pdf" : "office",
      }).pipe(
        // Asked for the whole file, never a range: WholeOnly cannot come back.
        Effect.catchTag("WholeOnly", Effect.die),
        Effect.catchTag("NotDownloadable", ({ mime_type }) =>
          Effect.fail(notADoc(mime_type))
        )
      );
      log.set({ drive: { file_changed: got.blanked === true } });
      return {
        ...given({ blanked: got.blanked }),
        base64: got.base64,
        content_type: got.mime_type || CONTENT_TYPES[input.format],
        next_char: null,
        text: null,
        truncated: false,
      };
    }
    return yield* new NotOffered({
      capability: `File > Download as .${input.format}`,
      planned_route:
        "the Drive API's files.export with that type, once the google-drive worker offers it",
      reason: `The google-drive worker exports a Google Doc as Markdown, PDF or Word, not yet as .${input.format}.`,
    });
  })
);

export const sharingHandlers = [
  listVersionsLive,
  publishDocumentLive,
  shareDocumentLive,
  requestApprovalLive,
  exportDocumentLive,
] as const;
