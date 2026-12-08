// A request's files. Attaching is Atlassian's two steps in one: the files are uploaded to the
// request's service desk as temporary files, then attached to the request, with the comment.
// Downloading follows Atlassian's redirect to the file; connect sends the credential only to
// Atlassian. File names and comments never go on the wide event.
import { multipart } from "atlassian";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { addAttachments, downloadAttachment } from "./contracts/attachments.ts";
import { service } from "./service.ts";
import { LOG, siteOf } from "./site.ts";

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
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { request: input.key });
    const { serviceDeskId } = yield* at
      .send({ method: "GET", path: at.request(input.key) })
      .pipe(service.as(Schema.Struct({ serviceDeskId: Schema.String })));
    const uploaded = yield* at
      .send({
        bytes: multipart(input.files),
        method: "POST",
        path: `${at.api}/servicedesk/${encodeURIComponent(serviceDeskId)}/attachTemporaryFile`,
      })
      .pipe(service.as(Uploaded));
    const attached = yield* at
      .send({
        body: {
          ...(input.comment === undefined
            ? {}
            : { additionalComment: { body: input.comment } }),
          public: input.public ?? true,
          temporaryAttachmentIds: uploaded.temporaryAttachments.map(
            (each) => each.temporaryAttachmentId
          ),
        },
        method: "POST",
        path: `${at.request(input.key)}/attachment`,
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
      path: `${at.request(input.key)}/attachment/${encodeURIComponent(input.attachment_id)}${input.thumbnail === true ? "/thumbnail" : ""}`,
    });
    log.set({ [LOG]: { bytes: Math.floor((file.base64.length * 3) / 4) } });
    return { base64: file.base64, content_type: file.content_type };
  })
);
