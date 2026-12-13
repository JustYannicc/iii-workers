import { given, UnexpectedAnswer } from "connect/service";
// A ticket's conversation: reading it, replying or adding a note, and the files on it.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  createComment,
  createUpload,
  downloadAttachment,
  listComments,
} from "./contracts.ts";
import { Meta, nextOf, pageQuery, sizeOf } from "./paging.ts";
import {
  attachmentOf,
  maybe,
  OneTicket,
  RawAttachment,
  ticketOf,
  ticketAt,
} from "./raw.ts";
import { service } from "./service.ts";

const RawComment = Schema.Struct({
  attachments: maybe(Schema.Array(RawAttachment)),
  author_id: Schema.Int,
  body: maybe(Schema.String),
  created_at: Schema.String,
  id: Schema.Int,
  plain_body: maybe(Schema.String),
  public: Schema.Boolean,
});

const CommentsPage = Schema.Struct({
  comments: Schema.Array(RawComment),
  meta: Meta,
});

export const listCommentsLive = implement(listComments, (input) =>
  Effect.gen(function* listCommentsHandler() {
    const log = yield* EvlogLogger;
    const size = yield* sizeOf(input.size);
    const found = yield* service
      .send({
        account: input.account,
        method: "GET",
        params: { ticket_id: input.ticket_id },
        path: `/api/v2/tickets/{ticket_id}/comments.json`,
        query: {
          ...pageQuery(size, input.cursor),
          sort: input.newest_first === true ? "-created_at" : "created_at",
        },
      })
      .pipe(service.as(CommentsPage));
    log.set({
      zendesk: { comments: found.comments.length, ticket: input.ticket_id },
    });
    return {
      comments: found.comments.map((raw) => ({
        attachments: (raw.attachments ?? []).map(attachmentOf),
        author_id: raw.author_id,
        body: raw.body ?? raw.plain_body ?? "",
        created_at: raw.created_at,
        id: raw.id,
        public: raw.public,
      })),
      next: nextOf(found.meta),
    };
  })
);

export const createCommentLive = implement(createComment, (input) =>
  Effect.gen(function* createCommentHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { public: input.public, ticket: input.ticket_id } });
    const { ticket } = yield* service
      .send({
        account: input.account,
        body: {
          ticket: given({
            comment: given({
              body: input.body,
              public: input.public,
              uploads: input.uploads,
            }),
            status: input.status,
          }),
        },
        method: "PUT",
        ...ticketAt(input.ticket_id),
      })
      .pipe(service.as(OneTicket));
    return ticketOf(ticket);
  })
);

// Zendesk keeps a comment's file under /attachments/token/<token>/?name=<file>, on the account's
// own subdomain or a brand's mapped host. Only the path is taken: connect sends it to the
// account's own subdomain, which serves every brand's files.
const FILES = /^\/attachments\/token\/(?<token>[A-Za-z0-9]+)\/?$/u;

const filePath = (contentUrl: string | null | undefined) => {
  if (typeof contentUrl !== "string" || !URL.canParse(contentUrl)) {
    return null;
  }
  const url = new URL(contentUrl);
  const token = FILES.exec(url.pathname)?.groups?.token;
  if (token === undefined) {
    return null;
  }
  return {
    params: { token },
    path: url.pathname.endsWith("/")
      ? "/attachments/token/{token}/"
      : "/attachments/token/{token}",
    query: Object.fromEntries(url.searchParams),
  };
};

export const downloadAttachmentLive = implement(
  downloadAttachment,
  ({ account, id }) =>
    Effect.gen(function* downloadAttachmentHandler() {
      const log = yield* EvlogLogger;
      log.set({ zendesk: { attachment: id } });
      const { attachment } = yield* service
        .send({
          account,
          method: "GET",
          params: { id },
          path: `/api/v2/attachments/{id}.json`,
        })
        .pipe(service.as(Schema.Struct({ attachment: RawAttachment })));
      const at = filePath(attachment.content_url);
      if (at === null) {
        return yield* new UnexpectedAnswer({
          reason:
            "the attachment's address is not one of Zendesk's file addresses",
          service: service.service.name,
        });
      }
      const file = yield* service.download({
        account,
        accept: "*/*",
        method: "GET",
        ...at,
      });
      // The type Zendesk recorded at upload: the file store may answer with a generic one.
      return { ...attachmentOf(attachment), base64: file.base64 };
    })
);

const Upload = Schema.Struct({
  upload: Schema.Struct({ attachment: RawAttachment, token: Schema.String }),
});

export const createUploadLive = implement(createUpload, (input) =>
  Effect.gen(function* createUploadHandler() {
    const log = yield* EvlogLogger;
    const { upload } = yield* service
      .send({
        account: input.account,
        bytes: { base64: input.base64, content_type: input.content_type },
        method: "POST",
        path: "/api/v2/uploads.json",
        query: { filename: input.file_name },
      })
      .pipe(service.as(Upload));
    log.set({ zendesk: { attachment: upload.attachment.id } });
    return { attachment: attachmentOf(upload.attachment), token: upload.token };
  })
);
