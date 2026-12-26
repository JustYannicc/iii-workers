import { Schema } from "effect";
import type { Types } from "effect";
import type { Item } from "watching/backend";

import { nullable } from "./reading.ts";
import { web } from "./service.ts";
import { dropout, storefront, WITHHELD, withName } from "./site.ts";

export const Card = Schema.Struct({
  href: Schema.NonEmptyString,
  series: nullable,
  title: Schema.NonEmptyString,
  tooltip: nullable,
});

/** A card of a season's page. */
export const SeasonCard = Schema.Struct({
  ...Card.fields,
  episode: nullable,
  own: nullable,
});

/** A card of the search page, whose title stands in one of two places. */
export const SearchCard = Schema.Struct({
  full: nullable,
  href: Schema.NonEmptyString,
  series: nullable,
  short: nullable,
});

/** What a card is: a thing to watch, one web-sessions withheld, or nothing that was expected. */
export type Read = Item | "withheld" | undefined;

/** A thing on Dropout. Read as a visitor it names no account, since it was read through none. */
export const thing = (
  account: string | undefined,
  {
    id,
    kind,
    path,
    title,
  }: Pick<Item, "id" | "kind" | "title"> & {
    readonly path: string;
  }
): Item => {
  const item: Types.Mutable<Item> = {
    id,
    kind,
    plays_in: "Dropout",
    service: web.id,
    title,
    url: storefront + path,
  };
  if (account !== undefined) {
    item.account = account;
  }
  return item;
};

export const itemOf = (
  account: string | undefined,
  card: typeof Card.Type
): Read => {
  if (card.href === WITHHELD || card.title.includes(WITHHELD)) {
    return "withheld";
  }
  const link = URL.parse(card.href, storefront);
  if (
    !link ||
    link.origin !== storefront ||
    link.username ||
    link.password ||
    !card.title.trim() ||
    dropout.site.pages.includes(link.pathname)
  ) {
    return undefined;
  }
  const segments = link.pathname.split("/");
  // Even a numeric tooltip cannot supply an opening link for a redacted card.
  if (segments.includes(WITHHELD)) {
    return "withheld";
  }
  if (
    !segments.slice(1).every((part) => /^(?:[\w-]+|season:\d+)$/u.test(part))
  ) {
    return undefined;
  }
  const video = segments.at(-2) === "videos";
  const collectionKind = card.series === null ? "other" : "show";
  const kind = video ? "video" : collectionKind;
  const number = /^collection-tooltip-(?<id>\d+)$/u.exec(card.tooltip ?? "")
    ?.groups?.id;
  const itemPath = video
    ? ["", ...segments.slice(-2)].join("/")
    : link.pathname;
  const id = number === undefined ? itemPath : `${kind}:${number}`;
  return thing(account, { id, kind, path: link.pathname, title: card.title });
};

/** The season a link leads to, or that a video's link goes through. */
export const seasonIn = (link: string | null | undefined) => {
  const number = /(?:^|\/)season:(?<number>[1-9]\d{0,5})(?:\/|$)/u.exec(
    link ?? ""
  )?.groups?.number;
  return number === undefined ? undefined : Number(number);
};

/** A card of a season: an episode when its label says which, or without one the video it is. */
export const seasonItemOf = (
  card: typeof SeasonCard.Type,
  { season, slug, title }: { season: number; slug: string; title: string }
): Read => {
  const item = itemOf(undefined, {
    ...card,
    // Only where the page itself found the link to be under the series the caller named.
    href: card.own === card.href ? withName(card.href, slug) : card.href,
  });
  if (item === undefined || item === "withheld") {
    return item;
  }
  const label = card.episode?.trim();
  const number = /^episode (?<number>\d{1,6})$/iu.exec(label ?? "")?.groups
    ?.number;
  // Every link here is under this series and goes through its season. Every card has a label, which
  // is empty for what is no episode: one that is missing or says anything else is not understood.
  if (
    card.own !== card.href ||
    seasonIn(item.url) !== season ||
    (number === undefined && label !== "")
  ) {
    return undefined;
  }
  return number === undefined
    ? item
    : {
        ...item,
        kind: "episode",
        show: { episode: Number(number), season, title },
      };
};

export const searchItemOf = ({
  full,
  href,
  series,
  short,
}: typeof SearchCard.Type): Read =>
  itemOf(undefined, {
    href,
    series,
    title: full ?? short ?? "",
    tooltip: null,
  });
