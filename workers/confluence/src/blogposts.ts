import { given } from "connect/service";
// Blog posts, as pages are handled: by space key, read as text, written from text or storage.
// Titles and bodies never go on the wide event; ids, counts and the site do.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  bodyOf,
  detailOf,
  keepsTheRest,
  listOf,
  RawContent,
  readContent,
  spaceIdOf,
  summaryOf,
  updateContent,
} from "./content.ts";
import {
  createBlogPost,
  getBlogPost,
  listBlogPosts,
  renameBlogPost,
  updateBlogPost,
} from "./contracts.ts";
import {
  createBlogPostAsked,
  renameBlogPostAsked,
  updateBlogPostAsked,
} from "./contracts/asked.ts";
import { service } from "./service.ts";
import { cursorOf, pageOf, siteOf } from "./site.ts";

export const listBlogPostsLive = implement(listBlogPosts, (input) =>
  Effect.gen(function* listBlogPostsHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { space: input.space });
    const found = yield* at
      .send({
        method: "GET",
        path: `${at.v2}/blogposts`,
        query: {
          cursor: input.cursor,
          limit: yield* pageOf(input.limit),
          sort: "-created-date",
          "space-id": yield* spaceIdOf(at, input.space),
          status: "current",
          title: input.title,
        },
      })
      .pipe(service.as(listOf(RawContent)));
    log.set({ confluence: { blogposts: found.results.length } });
    return {
      blogposts: found.results.map((each) => summaryOf(at, each)),
      next_cursor: cursorOf(found._links?.next),
    };
  })
);

export const getBlogPostLive = implement(getBlogPost, (input) =>
  Effect.gen(function* getBlogPostHandler() {
    const at = yield* siteOf(input, { blogpost: input.id });
    const post = yield* readContent(at, "blogposts", input.id);
    return detailOf(at, post, input.body);
  })
);

export const createBlogPostLive = implement(createBlogPost, (input) =>
  Effect.gen(function* createBlogPostHandler() {
    yield* requirePersonApproval(createBlogPost);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { space: input.space });
    yield* createBlogPostAsked.heldTo(input, at);
    const created = yield* at
      .send({
        body: given({
          body: {
            representation: "storage",
            value: (yield* bodyOf(input)) ?? "",
          },
          spaceId: yield* spaceIdOf(at, input.space),
          status: "current",
          title: input.title,
        }),
        method: "POST",
        path: `${at.v2}/blogposts`,
      })
      .pipe(service.as(RawContent));
    log.set({ confluence: { blogpost: created.id } });
    return summaryOf(at, created);
  })
);

export const renameBlogPostLive = implement(renameBlogPost, (input) =>
  Effect.gen(function* renameBlogPostHandler() {
    yield* requirePersonApproval(renameBlogPost);
    const at = yield* siteOf(input, { blogpost: input.id });
    yield* renameBlogPostAsked.heldTo(input, at);
    const { before, now } = yield* updateContent(at, "blogposts", input);
    return { ...summaryOf(at, now), before };
  })
);

export const updateBlogPostLive = implement(updateBlogPost, (input) =>
  Effect.gen(function* updateBlogPostHandler() {
    yield* requirePersonApproval(updateBlogPost);
    const at = yield* siteOf(input, { blogpost: input.id });
    yield* keepsTheRest(at, "blogposts", input);
    yield* updateBlogPostAsked.heldTo(input, at);
    const { before, now } = yield* updateContent(at, "blogposts", input);
    return { ...summaryOf(at, now), before };
  })
);
