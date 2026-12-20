import { ServiceRefused } from "connect/service";
// The handlers of a Google Doc's versions, sharing, approvals and downloads: each calls the
// google-drive worker's function and answers in this worker's words.
import { Effect } from "effect";
import {
  createPermission,
  downloadFile,
  listRevisions,
  readFile,
  startApproval,
  updateRevision,
} from "google-drive/contracts";
import { implement } from "iii-effect";

import { accountOf, drive, notADoc, theDocument } from "./drive.ts";
import { NotOffered } from "./fields.ts";
import {
  exportDocument,
  listVersions,
  publishDocument,
  requestApproval,
  shareDocument,
} from "./files.ts";
import { settings } from "./settings.ts";

/** Every version of a document, page after page, oldest first. */
const allRevisions = (account: string | undefined, documentId: string) =>
  Effect.gen(function* all() {
    const found: { readonly id: string; readonly published: boolean | null }[] =
      [];
    let token: string | undefined;
    do {
      const page = yield* drive(listRevisions, {
        ...accountOf({ account }),
        ...(token === undefined ? {} : { page_token: token }),
        file_id: documentId,
      });
      found.push(...page.revisions);
      token = page.next_page_token ?? undefined;
    } while (token !== undefined);
    return found;
  });

export const listVersionsLive = implement(listVersions, (input) =>
  Effect.gen(function* versions() {
    yield* theDocument(input);
    const page = yield* drive(listRevisions, {
      ...accountOf(input),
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
        published: revision.published === true,
        revision_id: revision.id,
      })),
    };
  })
);
export const publishDocumentLive = implement(publishDocument, (input) =>
  Effect.gen(function* publish() {
    yield* theDocument(input);
    const revisions = yield* allRevisions(input.account, input.document_id);
    const latest = revisions.at(-1);
    if (latest === undefined) {
      return yield* new ServiceRefused({
        reason: "Drive lists no version of the document to publish",
        service: "Google Drive",
        status: 404,
      });
    }
    const update = (id: string, published: boolean) =>
      drive(updateRevision, {
        ...accountOf(input),
        file_id: input.document_id,
        id,
        // As Publish to web does: later edits are published too.
        ...(published ? { publish_auto: true } : {}),
        published,
      });
    if (input.published) {
      yield* update(latest.id, true);
    } else {
      // Stopping means every version that is published, not only the latest.
      for (const revision of revisions.filter(
        (each) => each.published === true
      )) {
        yield* update(revision.id, false);
      }
    }
    return {
      published: input.published,
      web_link: input.published
        ? `https://docs.google.com/document/d/${encodeURIComponent(input.document_id)}/pub`
        : null,
    };
  })
);

export const shareDocumentLive = implement(shareDocument, (input) =>
  Effect.gen(function* share() {
    yield* theDocument(input);
    const permission = yield* drive(createPermission, {
      ...accountOf(input),
      ...(input.domain === undefined ? {} : { domain: input.domain }),
      ...(input.email === undefined ? {} : { email: input.email }),
      ...(input.message === undefined ? {} : { message: input.message }),
      ...(input.notify === undefined ? {} : { notify: input.notify }),
      ...(input.transfer_ownership === undefined
        ? {}
        : { transfer_ownership: input.transfer_ownership }),
      file_id: input.document_id,
      role: input.role,
      type: input.type ?? "user",
    });
    return { permission_id: permission.id };
  })
);
export const requestApprovalLive = implement(requestApproval, (input) =>
  Effect.gen(function* request() {
    yield* theDocument(input);
    const approval = yield* drive(startApproval, {
      ...accountOf(input),
      ...(input.due_at === undefined ? {} : { due_at: input.due_at }),
      ...(input.message === undefined ? {} : { message: input.message }),
      file_id: input.document_id,
      reviewers: input.reviewers,
    });
    return { approval_id: approval.id };
  })
);
const CONTENT_TYPES = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
} as const;

export const exportDocumentLive = implement(exportDocument, (input) =>
  Effect.gen(function* download() {
    const { file } = yield* theDocument(input);
    if (input.format === "md") {
      const { textMaxChars } = yield* settings.get;
      const read = yield* drive(readFile, {
        ...file,
        max_chars: textMaxChars,
      }).pipe(
        Effect.catchTag("NotText", ({ mime_type }) =>
          Effect.fail(notADoc(mime_type))
        )
      );
      return {
        base64: null,
        content_type: "text/markdown",
        text: read.text,
        truncated: read.truncated,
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
      return {
        base64: got.base64,
        content_type: got.mime_type || CONTENT_TYPES[input.format],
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
