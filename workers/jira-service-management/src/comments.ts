// A request's comments: public replies and internal notes. Their text never goes on the wide
// event.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { createComment, createCommentAsked } from "./contracts/asked.ts";
import { listComments } from "./contracts/requests.ts";
import { service } from "./service.ts";
import { nextOf, pageOfItems, personOf, User, When } from "./shapes.ts";
import { below, LOG, pageOf, siteOf } from "./site.ts";

const RawComment = Schema.Struct({
  author: Schema.optionalKey(User),
  body: Schema.optionalKey(Schema.String),
  created: When,
  id: Schema.String,
  public: Schema.optionalKey(Schema.Boolean),
});
const commentOf = (raw: typeof RawComment.Type) => ({
  author: personOf(raw.author),
  created: raw.created?.iso8601 ?? null,
  id: raw.id,
  public: raw.public ?? true,
  text: raw.body ?? "",
});

export const listCommentsLive = implement(listComments, (input) =>
  Effect.gen(function* listCommentsHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { request: input.key });
    const page = yield* at
      .send({
        method: "GET",
        ...below(at.request(input.key), "/comment"),
        query: {
          internal: input.public_only === true ? false : undefined,
          limit: yield* pageOf(input.limit),
          start: input.start,
        },
      })
      .pipe(service.as(pageOfItems(RawComment)));
    log.set({ [LOG]: { comments: page.values.length } });
    return { comments: page.values.map(commentOf), next_start: nextOf(page) };
  })
);

export const createCommentLive = implement(createComment, (input) =>
  Effect.gen(function* createCommentHandler() {
    yield* requirePersonApproval(createComment);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { request: input.key });
    yield* createCommentAsked.heldTo(input, at);
    const created = yield* at
      .send({
        body: { body: input.text, public: input.public },
        method: "POST",
        ...below(at.request(input.key), "/comment"),
      })
      .pipe(service.as(RawComment));
    log.set({ [LOG]: { comment: created.id } });
    return commentOf(created);
  })
);
