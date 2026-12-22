import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { asServiceFailed, ServiceFailed } from "watching/backend";
import type { Entry, List } from "watching/backend";

import { Card, entry } from "./card.ts";
import { watchingListItems, watchingLists } from "./contracts.ts";
import { web } from "./service.ts";
import { settings } from "./settings.ts";
import {
  collectionSteps,
  dropout,
  myList,
  storefront,
  visibleViewer,
  watching,
} from "./site.ts";

const lists = [
  { id: "my-list", kind: "watchlist", name: "My List", path: myList },
  {
    id: "continue-watching",
    kind: "continue",
    name: "Continue Watching",
    path: watching,
  },
] as const;

type Collection = (typeof lists)[number];
const problem = (code: string, reason: string) =>
  new ServiceFailed({ code, reason, service: web.id });

const changed = () =>
  problem(
    "unexpected",
    "Dropout did not show the expected collection, items or page links."
  );

const resolve = (asked?: string) =>
  Effect.gen(function* resolveHandler() {
    const { account, sign_in_url, status } = yield* web
      .find(asked)
      .pipe(Effect.mapError(asServiceFailed(web.id)));
    const log = yield* EvlogLogger;
    log.set({ dropout: { account } });
    const signIn = new ServiceFailed({
      code: "sign_in_required",
      reason:
        "Sign in to Dropout in Connections and select the viewer profile for this account.",
      service: web.id,
      sign_in_url,
    });
    if (status !== "connected") {
      return yield* signIn;
    }
    const { profiles } = yield* settings.get;
    const profile = Object.hasOwn(profiles, account)
      ? profiles[account]
      : undefined;
    return { account, log, profile, signIn };
  });

const nullable = Schema.NullOr(Schema.String);
const matches = Schema.Array(Schema.Struct({}));
const Answer = Schema.Struct({
  viewers: matches,
  headings: matches,
  grids: matches,
  links: matches,
  items: Schema.Unknown,
  page: Schema.Struct({
    card: nullable,
    footer: nullable,
    member: nullable,
    visitor: nullable,
    next: nullable,
    profile: nullable,
    signedIn: nullable,
    signedOut: nullable,
    title: nullable,
  }),
});

type Page = (typeof Answer.Type)["page"];

/** A page with a viewer's menu that arrived to its end: cut off, it can lack cards or its link to more. */
const arrived = (page: Page) => page.member !== null && page.footer !== null;

/** A signed-in viewer's page without a card anywhere or a link to more. */
const holdsNothing = (page: Page) =>
  page.signedIn !== null && page.card === null && page.next === null;

const decodeCards = dropout.as(Schema.Array(Card), "cards");

const failureFor = (tag: string, signIn: ServiceFailed) => {
  switch (tag) {
    case "NeedsPerson": {
      return signIn;
    }
    case "PageChanged":
    case "UnexpectedPage": {
      return changed();
    }
    case "NotAllowed": {
      return problem(
        "refused",
        "Web sessions refused to open the Dropout collection."
      );
    }
    default: {
      return problem(
        "unavailable",
        "Could not reach Dropout through web sessions."
      );
    }
  }
};

const read = (
  viewer: Effect.Success<ReturnType<typeof resolve>>,
  list: Collection,
  pageNumber: number
) =>
  Effect.gen(function* readHandler() {
    const { account, profile, signIn } = viewer;
    const path =
      pageNumber === 1 ? list.path : `${list.path}?page=${pageNumber}`;
    const [go, ...reads] = collectionSteps(path);
    const steps = [
      go,
      ...(profile === undefined ? [] : [visibleViewer]),
      ...reads,
    ];
    const { page, items, viewers, headings, grids, links } = yield* dropout
      .run({
        account,
        intent: "read",
        steps,
      })
      .pipe(
        Effect.flatMap(({ results }) =>
          dropout.as(Answer, "collection")(results)
        ),
        Effect.mapError((error) =>
          error._tag === "PageChanged" &&
          steps[error.step - 1] === visibleViewer
            ? signIn
            : failureFor(error._tag, signIn)
        )
      );
    if (
      page.signedOut !== null ||
      page.visitor !== null ||
      (profile !== undefined &&
        (viewers.length !== 1 ||
          profile !== page.profile ||
          page.profile.includes("[withheld]")))
    ) {
      return yield* signIn;
    }
    if (
      !arrived(page) ||
      grids.length !== 1 ||
      headings.length !== 1 ||
      page.title?.toLowerCase() !== list.name.toLowerCase()
    ) {
      return yield* changed();
    }
    const next = `${list.path}?page=${pageNumber + 1}`;
    if (
      links.length > 1 ||
      (links.length === 0 && page.next !== null) ||
      (links.length === 1 &&
        page.next !== next &&
        page.next !== storefront + next)
    ) {
      return yield* changed();
    }
    return {
      empty: holdsNothing(page),
      items,
      more: page.next !== null,
    };
  });

const invalid = () =>
  problem("refused", "Use a cursor returned for this Dropout list.");

export const listsLive = implement(
  watchingLists,
  ({ account, cursor, limit = 50 }) =>
    Effect.gen(function* listsLiveHandler() {
      const start = cursor === undefined ? 0 : 1;
      if (cursor !== undefined && cursor !== "1") {
        return yield* invalid();
      }
      const viewer = yield* resolve(account);
      const selected = lists.slice(start, start + limit);
      const found: List[] = [];
      for (const list of selected) {
        yield* read(viewer, list, 1);
        found.push({
          account: viewer.account,
          editable: false,
          id: list.id,
          kind: list.kind,
          name: list.name,
          service: web.id,
          url: storefront + list.path,
        });
      }
      viewer.log.set({ dropout: { lists: found.length } });
      return {
        account: viewer.account,
        lists: found,
        next_cursor: start + found.length < lists.length ? "1" : null,
      };
    })
);

export const itemsLive = implement(
  watchingListItems,
  ({ account, cursor, limit = 50, list }) =>
    Effect.gen(function* itemsLiveHandler() {
      const collection = lists.find(({ id }) => id === list);
      if (!collection) {
        return yield* problem(
          "not_found",
          "Choose My List or Continue Watching."
        );
      }
      const parts = /^(?<page>[1-9]\d{0,7}):(?<offset>0|[1-9]\d{0,5})$/u.exec(
        cursor ?? "1:0"
      )?.groups;
      if (!parts) {
        return yield* invalid();
      }
      const viewer = yield* resolve(account);
      const start = Number(parts.page);
      let offset = Number(parts.offset);
      let omitted = 0;
      // Bound consecutive withheld pages so a read cannot chase an endless next link.
      for (let page = start; page < start + 3; page += 1) {
        const answer = yield* read(viewer, collection, page);
        const items = yield* decodeCards(answer.items).pipe(
          Effect.mapError(changed)
        );
        // The storefront sends the cards with the page, and a viewer with nothing in a list gets
        // its grid bare. Only the first page of a list can be that.
        if (items.length === 0) {
          if (page > 1 || offset > 0 || !answer.empty) {
            return yield* changed();
          }
          viewer.log.set({ dropout: { count: 0, list, omitted, page } });
          return { account: viewer.account, entries: [], next_cursor: null };
        }
        if (offset >= items.length) {
          return yield* invalid();
        }
        const entries: Entry[] = [];
        let next = answer.more ? `${page + 1}:0` : null;
        for (const [index, card] of items.entries()) {
          if (index < offset) {
            continue;
          }
          const mapped = entry(viewer.account, card);
          if (mapped === "withheld") {
            omitted += 1;
            continue;
          }
          if (mapped === undefined) {
            return yield* changed();
          }
          // Resume at the next readable source card, even after skipped cards.
          if (entries.length === limit) {
            next = `${page}:${index}`;
            break;
          }
          entries.push(mapped);
        }
        viewer.log.set({
          dropout: { count: entries.length, list, omitted, page },
        });
        if (entries.length > 0) {
          return { account: viewer.account, entries, next_cursor: next };
        }
        if (!answer.more) {
          break;
        }
        offset = 0;
      }
      return yield* problem(
        "unavailable",
        "Web sessions withheld every remaining item link on the Dropout pages read."
      );
    })
);
