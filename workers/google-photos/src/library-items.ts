// Media items this app uploaded: one request each through the google-photos-library service.
// mediaItems.batchGet names each id as a repeated query key, which connect cannot send, so
// google-photos::library-items::batch-get reads each item on its own and answers per item, as batchGet
// does.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  batchGetLibraryItems,
  describeUpdateLibraryItem,
  newDescription,
  getLibraryItem,
  listLibraryItems,
  searchLibraryItems,
  updateLibraryItem,
} from "./item-contracts.ts";
import {
  GoogleItem,
  itemOf,
  ItemPage,
  NotAsApproved,
} from "./library-shapes.ts";
import { note } from "./note.ts";
import { library } from "./service.ts";
import { settings } from "./settings.ts";

const itemPath = (id: string) => ({
  params: { item: id },
  path: `/v1/mediaItems/{item}`,
});
const Item = library.as(GoogleItem);

const page = Effect.map((answer: typeof ItemPage.Type) => ({
  items: (answer.mediaItems ?? []).map(itemOf),
  next_page_token: answer.nextPageToken ?? null,
}));

export const readLibraryItem = (account: string | undefined, id: string) =>
  library.send({ account, method: "GET", ...itemPath(id) }).pipe(Item);

export const getLibraryItemLive = implement(getLibraryItem, ({ account, id }) =>
  note({ item: id }).pipe(
    Effect.andThen(readLibraryItem(account, id)),
    Effect.map(itemOf)
  )
);

export const batchGetLibraryItemsLive = implement(
  batchGetLibraryItems,
  ({ account, ids }) =>
    settings.get
      .pipe(
        Effect.flatMap(({ batchConcurrency }) =>
          Effect.forEach(
            ids,
            (id) =>
              readLibraryItem(account, id).pipe(
                Effect.map((item) => ({
                  id,
                  item: itemOf(item),
                  reason: null,
                })),
                // What batchGet answers per item: this id is unknown or malformed. A rate limit, an
                // outage or the sign-in is every item's, so it fails the call.
                Effect.catchTag("ServiceRefused", (refused) =>
                  refused.status === 400 || refused.status === 404
                    ? Effect.succeed({
                        id,
                        item: null,
                        reason: refused.message,
                      })
                    : Effect.fail(refused)
                )
              ),
            { concurrency: batchConcurrency }
          )
        )
      )
      .pipe(
        Effect.tap((results) =>
          note({
            count: results.length,
            missing: results.filter((each) => each.item === null).length,
          })
        ),
        Effect.map((results) => ({ results }))
      )
);

export const listLibraryItemsLive = implement(listLibraryItems, (input) =>
  library
    .send({
      account: input.account,
      method: "GET",
      path: "/v1/mediaItems",
      query: { pageSize: input.limit, pageToken: input.page_token },
    })
    .pipe(
      library.as(ItemPage),
      page,
      Effect.tap(({ items }) => note({ count: items.length }))
    )
);

/** A day such as 2026-07-14 as Google's Date. */
const dateOf = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return { day: date ?? 0, month: month ?? 0, year: year ?? 0 };
};

// Google's search filters for what was given; none when nothing was.
export const filtersOf = (input: typeof searchLibraryItems.input.Type) => {
  const filters = {
    ...(input.categories === undefined &&
    input.excluded_categories === undefined
      ? {}
      : {
          contentFilter: {
            ...(input.categories === undefined
              ? {}
              : { includedContentCategories: input.categories }),
            ...(input.excluded_categories === undefined
              ? {}
              : { excludedContentCategories: input.excluded_categories }),
          },
        }),
    ...(input.from === undefined && input.to === undefined
      ? {}
      : {
          dateFilter: {
            ranges: [
              {
                endDate: dateOf(input.to ?? "9999-12-31"),
                startDate: dateOf(input.from ?? "0001-01-01"),
              },
            ],
          },
        }),
    ...(input.include_archived === undefined
      ? {}
      : { includeArchivedMedia: input.include_archived }),
    ...(input.type === undefined
      ? {}
      : { mediaTypeFilter: { mediaTypes: [input.type] } }),
  };
  return Object.keys(filters).length === 0 ? {} : { filters };
};

export const searchLibraryItemsLive = implement(searchLibraryItems, (input) => {
  const dated = input.from !== undefined || input.to !== undefined;
  return library
    .send({
      account: input.account,
      body: {
        ...(input.album_id === undefined ? {} : { albumId: input.album_id }),
        ...filtersOf(input),
        // Google orders only searches with a date filter.
        ...(dated && input.oldest_first === true
          ? { orderBy: "MediaMetadata.creation_time" }
          : {}),
        ...(input.limit === undefined ? {} : { pageSize: input.limit }),
        ...(input.page_token === undefined
          ? {}
          : { pageToken: input.page_token }),
      },
      method: "POST",
      path: "/v1/mediaItems:search",
      reads: true,
    })
    .pipe(
      library.as(ItemPage),
      page,
      Effect.tap(({ items }) => note({ count: items.length }))
    );
});

/** The item, once it is called what the person read; NotAsApproved otherwise. */
export const isItem = (
  account: string | undefined,
  { filename, id }: { readonly filename: string; readonly id: string }
) =>
  readLibraryItem(account, id).pipe(
    Effect.filterOrFail(
      (item) => (item.filename ?? "") === filename,
      () => new NotAsApproved({ id, what: "item" })
    )
  );

export const updateLibraryItemLive = implement(updateLibraryItem, (input) =>
  Effect.gen(function* describing() {
    yield* requirePersonApproval(updateLibraryItem);
    const { account, description, description_now, id } = input;
    yield* note({ item: id });
    const now = yield* isItem(account, input);
    if ((now.description ?? "") !== description_now) {
      return yield* new NotAsApproved({ id, what: "item" });
    }
    const changed = yield* library
      .send({
        account,
        body: { description },
        method: "PATCH",
        ...itemPath(id),
        query: { updateMask: "description" },
      })
      .pipe(Item);
    return itemOf(changed);
  })
);
export const describeUpdateLibraryItemLive = implementDescription(
  describeUpdateLibraryItem,
  newDescription.line
);
