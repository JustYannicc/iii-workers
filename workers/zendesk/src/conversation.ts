import { given, UnexpectedAnswer } from "connect/service";
// A ticket's conversation: reading it, replying or adding a note, and the files on it.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { downloadAttachment, listComments } from "./contracts.ts";
import { exactly, notFound } from "./held.ts";
import { Meta, nextOf, pageQuery, sizeOf } from "./paging.ts";
import { attachmentOf, maybe, RawAttachment } from "./raw.ts";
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

/** As many pages of 100 as are read for a ticket's files: more than Zendesk keeps comments on one. */
const MOST_PAGES = 60;

/**
 * Every file on a ticket, images inside a text among them, as `now` names them: the oldest first, one
 * on an internal note saying so; none for none. Fails when Zendesk does not name each, or does not say
 * that these are all.
 */
export const filesOn = Effect.fnUntraced(function* filesOn(
  account: string | undefined,
  ticket: number
) {
  const files: string[] = [];
  let cursor: string | null | undefined;
  for (let page = 0; page < MOST_PAGES && cursor !== null; page += 1) {
    const found = yield* exactly({
      account,
      method: "GET",
      params: { ticket_id: ticket },
      path: `/api/v2/tickets/{ticket_id}/comments.json`,
      query: {
        ...pageQuery(100, cursor),
        include_inline_images: "true",
        sort: "created_at",
      },
    }).pipe(service.as(CommentsPage));
    for (const { attachments, public: isPublic } of found.comments) {
      if (attachments === undefined || attachments === null) {
        return yield* notFound("thing its path names");
      }
      for (const { file_name: name } of attachments) {
        if (name === undefined || name === null || name === "") {
          return yield* notFound("thing its path names");
        }
        files.push(isPublic ? name : `${name} (internal)`);
      }
    }
    cursor = nextOf(found.meta);
    // Not said to be the last page is not the last page.
    if (cursor === null && found.meta?.has_more !== false) {
      return yield* notFound("thing its path names");
    }
  }
  if (cursor !== null) {
    return yield* notFound("thing its path names");
  }
  const named = files.join(", ");
  if (named === "none") {
    // A file may be called that.
    return "none (a file)";
  }
  return files.length === 0 ? "none" : named;
});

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

const isPage = (type: string | null | undefined) =>
  type?.toLowerCase().startsWith("text/html") === true;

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
      if (isPage(file.content_type) && !isPage(attachment.content_type)) {
        return yield* new UnexpectedAnswer({
          reason:
            "Zendesk answered with a page, such as one to sign in, and not with the attachment",
          service: service.service.name,
        });
      }
      // The type Zendesk recorded at upload: the file store may answer with a generic one.
      const about = attachmentOf(attachment);
      log.set({ zendesk: { file_changed: file.blanked === true } });
      return {
        ...about,
        ...given({ blanked: file.blanked }),
        base64: file.base64,
      };
    })
);
