import { multipart } from "atlassian";
// A file on a page or blog post. Uploading is v1's multipart form, with minorEdit, which Confluence
// requires, and the comment as text parts. Downloading reads the attachment's details from v2, at
// the version asked for, then its bytes through connect's download at v1's download address,
// which sends on to Atlassian's media store; connect follows that without the credential. Names
// go on the answer, never on the wide event; ids, types and sizes do.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  downloadAttachment,
  InputRefused,
  UnexpectedAnswer,
  uploadAttachment,
} from "./contracts.ts";
import { uploadAttachmentAsked } from "./contracts/asked.ts";
import { service } from "./service.ts";
import { siteOf } from "./site.ts";

const Details = Schema.Struct({
  blogPostId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  customContentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  id: Schema.String,
  mediaType: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pageId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.String,
});

const Uploaded = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      _links: Schema.optionalKey(
        Schema.Struct({ webui: Schema.optionalKey(Schema.String) })
      ),
      id: Schema.String,
      title: Schema.String,
      version: Schema.optionalKey(Schema.Struct({ number: Schema.Int })),
    })
  ),
});

export const uploadAttachmentLive = implement(uploadAttachment, (input) =>
  Effect.gen(function* uploadAttachmentHandler() {
    yield* requirePersonApproval(uploadAttachment);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { content: input.id });
    yield* uploadAttachmentAsked.heldTo(input, at);
    log.set({
      confluence: {
        content_type: input.file.content_type,
        size: Buffer.byteLength(input.file.base64, "base64"),
      },
    });
    // PUT makes a file of the same name its next version, where POST would refuse it.
    const answer = yield* at
      .send({
        bytes: multipart([input.file], {
          minorEdit: String(input.minor_edit ?? true),
          ...(input.comment === undefined ? {} : { comment: input.comment }),
        }),
        method: "PUT",
        params: { id: input.id },
        path: `${at.v1}/content/{id}/child/attachment`,
      })
      .pipe(service.as(Uploaded));
    const [first] = answer.results;
    if (first === undefined) {
      return yield* new UnexpectedAnswer({
        reason: "Confluence took the upload but named no attachment.",
        service: "Confluence",
      });
    }
    log.set({ confluence: { attachment: first.id } });
    return {
      id: first.id,
      name: first.title,
      url: at.web(first._links?.webui),
      version: first.version?.number ?? null,
    };
  })
);

export const downloadAttachmentLive = implement(downloadAttachment, (input) =>
  Effect.gen(function* downloadAttachmentHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { attachment: input.id });
    const id = input.id.startsWith("att") ? input.id : `att${input.id}`;
    // At a version, its own details: a file may have been renamed since.
    const details = yield* at
      .send({
        method: "GET",
        params: { id },
        path: `${at.v2}/attachments/{id}`,
        ...(input.version === undefined
          ? {}
          : { query: { version: input.version } }),
      })
      .pipe(service.as(Details));
    const container =
      details.pageId ?? details.blogPostId ?? details.customContentId;
    if (container === undefined || container === null) {
      return yield* new InputRefused({
        reason:
          "The attachment belongs to no page or blog post Confluence names.",
      });
    }
    const file = yield* at.download({
      method: "GET",
      params: { container, id: details.id },
      path: `${at.v1}/content/{container}/child/attachment/{id}/download`,
      ...(input.version === undefined
        ? {}
        : { query: { version: input.version } }),
    });
    const size = Buffer.byteLength(file.base64, "base64");
    const contentType = file.content_type ?? details.mediaType ?? null;
    log.set({
      confluence: {
        content_type: contentType,
        file_changed: file.blanked === true,
        size,
      },
    });
    return {
      ...given({ blanked: file.blanked }),
      base64: file.base64,
      content_type: contentType,
      name: details.title,
      size,
    };
  })
);
