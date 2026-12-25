import { multipart } from "atlassian";
// A request's files. Attaching is Atlassian's two steps in one: the files are uploaded to the
// request's service desk as temporary files, then attached to the request, with the comment.
// Downloading follows Atlassian's redirect to the file; connect sends the credential only to
// Atlassian. File names and comments never go on the wide event.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { addAttachments, addAttachmentsAsked } from "./contracts/asked.ts";
import { downloadAttachment } from "./contracts/attachments.ts";
import { service } from "./service.ts";
import { below, LOG, siteOf } from "./site.ts";

const Uploaded = Schema.Struct({
  temporaryAttachments: Schema.Array(
    Schema.Struct({ temporaryAttachmentId: Schema.String })
  ),
});
const Attached = Schema.Struct({
  attachments: Schema.optionalKey(
    Schema.Struct({
      values: Schema.Array(
        Schema.Struct({ filename: Schema.optionalKey(Schema.String) })
      ),
    })
  ),
});

export const addAttachmentsLive = implement(addAttachments, (input) =>
  Effect.gen(function* addAttachmentsHandler() {
    yield* requirePersonApproval(addAttachments);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { request: input.key });
    yield* addAttachmentsAsked.heldTo(input, at);
    const { serviceDeskId } = yield* at
      .send({ method: "GET", ...at.request(input.key) })
      .pipe(service.as(Schema.Struct({ serviceDeskId: Schema.String })));
    const uploaded = yield* at
      .send({
        bytes: multipart(input.files),
        method: "POST",
        params: { serviceDeskId },
        path: `${at.api}/servicedesk/{serviceDeskId}/attachTemporaryFile`,
      })
      .pipe(service.as(Uploaded));
    const attached = yield* at
      .send({
        body: {
          ...(input.comment === undefined
            ? {}
            : { additionalComment: { body: input.comment } }),
          public: input.public,
          temporaryAttachmentIds: uploaded.temporaryAttachments.map(
            (each) => each.temporaryAttachmentId
          ),
        },
        method: "POST",
        ...below(at.request(input.key), "/attachment"),
      })
      .pipe(service.as(Attached));
    const names = (attached.attachments?.values ?? []).map((each, index) => ({
      name: each.filename ?? input.files[index]?.name ?? "",
    }));
    log.set({
      [LOG]: { attachments: names.length, service_desk: serviceDeskId },
    });
    return { attachments: names };
  })
);

export const downloadAttachmentLive = implement(downloadAttachment, (input) =>
  Effect.gen(function* downloadAttachmentHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, {
      attachment: input.attachment_id,
      request: input.key,
    });
    const file = yield* at.download({
      method: "GET",
      ...below(
        at.request(input.key),
        input.thumbnail === true
          ? "/attachment/{attachment_id}/thumbnail"
          : "/attachment/{attachment_id}",
        { attachment_id: input.attachment_id }
      ),
    });
    log.set({
      [LOG]: {
        bytes: Math.floor((file.base64.length * 3) / 4),
        file_changed: file.blanked === true,
      },
    });
    return {
      ...given({ blanked: file.blanked }),
      base64: file.base64,
      content_type: file.content_type,
    };
  })
);
