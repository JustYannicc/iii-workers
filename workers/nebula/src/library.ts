import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { List, Subscription } from "watching/backend";

import { changed, readItems } from "./cards.ts";
import {
  ServiceFailed,
  watchingListItems,
  watchingLists,
  watchingSubscriptions,
} from "./contracts.ts";
import { home, web } from "./service.ts";
import { settings } from "./settings.ts";
import {
  channels,
  episodes,
  cardTitle,
  emptyMessage,
  row,
  libraryLink,
  loginForm,
  nebula,
  podcasts,
  watchLater,
} from "./site.ts";
import type { LibraryPage } from "./site.ts";

const service = nebula.site.id;
const signIn = (url: string) =>
  new ServiceFailed({
    code: "sign_in_required",
    reason: "Sign in to Nebula through Connections.",
    service,
    sign_in_url: url,
  });

const accountFor = (name?: string) =>
  Effect.gen(function* resolveAccount() {
    const selected = yield* web.find(name).pipe(
      Effect.mapError((failure) => {
        if (failure._tag === "AccountNotFound") {
          if (failure.available.length === 0) {
            return signIn(failure.sign_in_url);
          }
          return new ServiceFailed({
            code: "account_not_found",
            reason: "Choose a connected Nebula account.",
            service,
            sign_in_url: failure.sign_in_url,
          });
        }
        return new ServiceFailed({
          code: "unavailable",
          reason: "Connect did not answer.",
          service,
        });
      })
    );
    const { include_podcasts } = yield* settings.get;
    const log = yield* EvlogLogger;
    log.set({ nebula: { account: selected.account, include_podcasts } });
    if (selected.status !== "connected") {
      return yield* signIn(selected.sign_in_url);
    }
    return {
      account: selected.account,
      include_podcasts,
      url: selected.sign_in_url,
    };
  });

const State = Schema.Struct({
  empty: Schema.NullOr(Schema.String),
  heading: Schema.NullOr(Schema.String),
  library: Schema.NullOr(Schema.String),
  login: Schema.NullOr(Schema.String),
});

const readCards = (
  selected: { account: string; url: string },
  page: LibraryPage
) =>
  Effect.gen(function* libraryPage() {
    const episode = page === episodes;
    const title = episode ? "a[title][href]" : cardTitle;
    const link = episode ? title : `a:has(> ${cardTitle})`;
    const { results, account } = yield* nebula
      .run({
        account: selected.account,
        intent: "read",
        steps: [
          { do: "go", path: page.path },
          {
            do: "wait",
            target: { css: `${row} ${title}, ${emptyMessage}, ${loginForm}` },
            timeout_ms: 6000,
          },
          {
            as: "state",
            do: "read",
            fields: {
              empty: { css: emptyMessage },
              heading: { css: "main h1" },
              library: { attr: "href", css: libraryLink },
              login: { attr: "id", css: loginForm },
            },
          },
          {
            as: "cards",
            do: "read",
            each: row,
            fields: {
              href: { attr: "href", css: link },
              title: { attr: "title", css: title },
            },
          },
        ],
      })
      .pipe(
        Effect.mapError((failure) => {
          if (failure._tag === "NeedsPerson") {
            return signIn(selected.url);
          }
          return failure._tag === "PageChanged"
            ? changed()
            : new ServiceFailed({
                code: "unavailable",
                reason: "Could not load the Nebula Library.",
                service,
              });
        })
      );
    const state = yield* nebula.as(State, "Library")(results.state);
    if (state.login !== null) {
      return yield* signIn(selected.url);
    }
    if (
      account !== selected.account ||
      state.library === null ||
      state.heading !== page.name
    ) {
      return yield* changed();
    }
    return yield* readItems(account, page, state.empty, results.cards);
  }).pipe(Effect.catchTag("UnexpectedPage", () => Effect.fail(changed())));

interface Request {
  readonly cursor?: string;
  readonly limit?: number;
}

const slice = <T>(
  rows: readonly T[],
  { cursor = "0", limit = 50 }: Request,
  omitted = 0
) =>
  Effect.gen(function* windowOf() {
    const log = yield* EvlogLogger;
    log.set({ nebula: { loaded: rows.length + omitted, omitted } });
    if (rows.length === 0 && omitted > 0) {
      return yield* new ServiceFailed({
        code: "unavailable",
        reason:
          "Web-sessions withheld every loaded item link. Open the list in Nebula.",
        service,
      });
    }
    const start = Number(cursor);
    if (!/^\d+$/u.test(cursor) || (start !== 0 && start >= rows.length)) {
      return yield* new ServiceFailed({
        code: "refused",
        reason: "Use the cursor from the previous page or start again.",
        service,
      });
    }
    const end = start + limit;
    return {
      // What the page holds besides, so it is said with every part of it.
      missing:
        omitted === 0
          ? {}
          : {
              incomplete: {
                code: "unavailable",
                reason: `items whose link web-sessions withheld are missing, and Nebula itself shows them: ${omitted}`,
              },
            },
      next_cursor: end < rows.length ? String(end) : null,
      values: rows.slice(start, end),
    };
  });

const listsFor = (include: boolean) =>
  include ? [watchLater, channels, episodes, podcasts] : [watchLater, channels];

export const listsLive = implement(watchingLists, (input) =>
  Effect.gen(function* listLibrary() {
    const selected = yield* accountFor(input.account);
    // Check the live session even when Connect still remembers it as connected.
    yield* readCards(selected, watchLater);
    const { account } = selected;
    const lists = listsFor(selected.include_podcasts).map((page): List => ({
      account,
      editable: false,
      id: page.id,
      kind: page === watchLater ? "watch_later" : "other",
      name: page.name,
      service,
      url: home + page.path,
    }));
    const { values, next_cursor } = yield* slice(lists, input);
    return { account, lists: values, next_cursor };
  })
);

export const listItemsLive = implement(watchingListItems, (input) =>
  Effect.gen(function* listItems() {
    const selected = yield* accountFor(input.account);
    const page = listsFor(selected.include_podcasts).find(
      ({ id }) => id === input.list
    );
    if (page === undefined) {
      return yield* new ServiceFailed({
        code: "not_found",
        reason: "Choose a list returned by the Nebula Library.",
        service,
      });
    }
    const cards = yield* readCards(selected, page);
    const { missing, values, next_cursor } = yield* slice(
      cards.items,
      input,
      cards.omitted
    );
    const entries = values.map(({ name, ...card }) => ({
      item: { ...card, kind: page.kind, plays_in: "Nebula", title: name },
    }));
    return { ...missing, account: selected.account, entries, next_cursor };
  })
);

export const subscriptionsLive = implement(watchingSubscriptions, (input) =>
  Effect.gen(function* subscriptions() {
    const selected = yield* accountFor(input.account);
    const followed = yield* readCards(selected, channels);
    const shows = selected.include_podcasts
      ? yield* readCards(selected, podcasts)
      : { items: [], omitted: 0 };
    const rows: Subscription[] = [
      ...followed.items.map((card): Subscription => ({
        ...card,
        kind: "channel",
      })),
      ...shows.items.map((card): Subscription => ({ ...card, kind: "show" })),
    ];
    const { missing, values, next_cursor } = yield* slice(
      rows,
      input,
      followed.omitted + shows.omitted
    );
    return {
      ...missing,
      account: selected.account,
      next_cursor,
      subscriptions: values,
    };
  })
);
