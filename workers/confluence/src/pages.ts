import { given } from "connect/service";
// Search, spaces and pages. Each is one or two requests through connect under the site's prefix.
// Titles and bodies never go on the wide event; ids, counts and the site do.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  bodyOf,
  contentPath,
  detailOf,
  listOf,
  RawContent,
  RawSpace,
  readContent,
  spaceIdOf,
  summaryOf,
  updateContent,
} from "./content.ts";
import type { At } from "./content.ts";
import {
  createPage,
  deletePage,
  getPage,
  listPages,
  listSpaces,
  searchContent,
  updatePage,
} from "./contracts.ts";
import {
  createPageAsked,
  deletePageAsked,
  updatePageAsked,
} from "./contracts/asked.ts";
import { service } from "./service.ts";
import { cursorOf, pageOf, siteOf } from "./site.ts";
import { storageToText } from "./storage.ts";

/** A page as a list shows it: a blog post's summary and its parent. */
const pageSummaryOf = (at: At, page: RawContent) => ({
  ...summaryOf(at, page),
  parent_id: page.parentId ?? null,
});

/** The spaces given by numeric id (`ids`) or by key, joined as Confluence takes them. */
const idsOf = (refs: readonly string[] | undefined, ids: boolean) => {
  const chosen = (refs ?? []).filter((ref) => /^[0-9]+$/u.test(ref) === ids);
  return chosen.length === 0 ? undefined : chosen.join(",");
};

export const searchContentLive = implement(searchContent, (input) =>
  Effect.gen(function* searchContentHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input);
    const found = yield* at
      .send({
        method: "GET",
        path: `${at.v1}/search`,
        query: {
          cql: input.cql,
          cursor: input.cursor,
          // v1 search reads a cursor only with next=true, as its next link carries it.
          next: input.cursor === undefined ? undefined : true,
          limit: yield* pageOf(input.limit),
        },
      })
      .pipe(
        service.as(
          listOf(
            Schema.Struct({
              content: Schema.optionalKey(
                Schema.Struct({
                  id: Schema.optionalKey(Schema.String),
                  type: Schema.optionalKey(Schema.String),
                })
              ),
              excerpt: Schema.optionalKey(Schema.String),
              lastModified: Schema.optionalKey(Schema.String),
              resultGlobalContainer: Schema.optionalKey(
                Schema.Struct({ title: Schema.String })
              ),
              title: Schema.String,
              url: Schema.optionalKey(Schema.String),
            })
          )
        )
      );
    log.set({ confluence: { results: found.results.length } });
    return {
      next_cursor: cursorOf(found._links?.next),
      results: found.results.map((result) => ({
        // Confluence marks the words that matched; the marks are not text.
        excerpt: storageToText(
          (result.excerpt ?? "").replaceAll(/@@@(?:end)?hl@@@/gu, "")
        ),
        id: result.content?.id ?? null,
        last_modified: result.lastModified ?? null,
        space: result.resultGlobalContainer?.title ?? null,
        title: storageToText(result.title.replaceAll(/@@@(?:end)?hl@@@/gu, "")),
        type: result.content?.type ?? null,
        url: at.web(result.url),
      })),
    };
  })
);

export const listSpacesLive = implement(listSpaces, (input) =>
  Effect.gen(function* listSpacesHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input);
    const limit = yield* pageOf(input.limit);
    const ids = idsOf(input.keys, true);
    const keys = idsOf(input.keys, false);
    const page = (filter: Readonly<Record<string, string>>, size: number) =>
      at
        .send({
          method: "GET",
          path: `${at.v2}/spaces`,
          query: { cursor: input.cursor, ...filter, limit: size },
        })
        .pipe(service.as(listOf(RawSpace)));
    // Confluence takes ids and keys as two filters that must both hold, so spaces named both ways
    // are looked up each way and the answers merged, all of them at once.
    const found =
      ids !== undefined && keys !== undefined
        ? yield* Effect.all(
            [
              page({ ids }, Math.min(250, ids.split(",").length)),
              page({ keys }, Math.min(250, keys.split(",").length)),
            ],
            { concurrency: 2 }
          ).pipe(
            Effect.map(([byId, byKey]) => ({
              _links: undefined,
              results: [
                ...byId.results,
                ...byKey.results.filter(
                  (space) => !byId.results.some((each) => each.id === space.id)
                ),
              ],
            }))
          )
        : yield* page(
            {
              ...(ids === undefined ? {} : { ids }),
              ...(keys === undefined ? {} : { keys }),
            },
            limit
          );
    log.set({ confluence: { spaces: found.results.length } });
    return {
      next_cursor: cursorOf(found._links?.next),
      spaces: found.results.map((space) => ({
        id: space.id,
        key: space.key,
        name: space.name,
        type: space.type ?? null,
        url: at.web(space._links?.webui),
      })),
    };
  })
);

export const listPagesLive = implement(listPages, (input) =>
  Effect.gen(function* listPagesHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { space: input.space });
    const spaceId = yield* spaceIdOf(at, input.space);
    const found = yield* at
      .send({
        method: "GET",
        path: `${at.v2}/pages`,
        query: {
          cursor: input.cursor,
          limit: yield* pageOf(input.limit),
          "space-id": spaceId,
          status: "current",
          title: input.title,
        },
      })
      .pipe(service.as(listOf(RawContent)));
    log.set({ confluence: { pages: found.results.length } });
    return {
      next_cursor: cursorOf(found._links?.next),
      pages: found.results.map((each) => pageSummaryOf(at, each)),
    };
  })
);

export const getPageLive = implement(getPage, (input) =>
  Effect.gen(function* getPageHandler() {
    const at = yield* siteOf(input, { page: input.id });
    const page = yield* readContent(at, "pages", input.id);
    return { ...detailOf(at, page), parent_id: page.parentId ?? null };
  })
);

export const createPageLive = implement(createPage, (input) =>
  Effect.gen(function* createPageHandler() {
    yield* requirePersonApproval(createPage);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { space: input.space });
    yield* createPageAsked.heldTo(input, at);
    const created = yield* at
      .send({
        body: given({
          body: {
            representation: "storage",
            value: (yield* bodyOf(input)) ?? "",
          },
          parentId: input.parent_id,
          spaceId: yield* spaceIdOf(at, input.space),
          status: "current",
          title: input.title,
        }),
        method: "POST",
        path: `${at.v2}/pages`,
        // Without a parent Confluence puts a page under the space's homepage; root-level puts
        // it at the top of the page tree, as the call asked.
        query: {
          "root-level": input.parent_id === undefined ? true : undefined,
        },
      })
      .pipe(service.as(RawContent));
    log.set({ confluence: { page: created.id } });
    return pageSummaryOf(at, created);
  })
);

export const updatePageLive = implement(updatePage, (input) =>
  Effect.gen(function* updatePageHandler() {
    yield* requirePersonApproval(updatePage);
    const at = yield* siteOf(input, { page: input.id });
    yield* updatePageAsked.heldTo(input, at);
    const { before, now } = yield* updateContent(at, "pages", input);
    return { ...pageSummaryOf(at, now), before };
  })
);

export const deletePageLive = implement(deletePage, (input) =>
  Effect.gen(function* deletePageHandler() {
    yield* requirePersonApproval(deletePage);
    const at = yield* siteOf(input, { page: input.id });
    yield* deletePageAsked.heldTo(input, at);
    yield* at.send({
      method: "DELETE",
      ...contentPath(at, "pages", input.id),
    });
    return { id: input.id };
  })
);
