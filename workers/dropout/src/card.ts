import { Schema } from "effect";
import type { Entry } from "watching/backend";

import { web } from "./service.ts";
import { dropout, listSlug, storefront } from "./site.ts";

const nullable = Schema.NullOr(Schema.String);
export const Card = Schema.Struct({
  href: Schema.NonEmptyString,
  series: nullable,
  title: Schema.NonEmptyString,
  tooltip: nullable,
});

export const entry = (
  account: string,
  card: typeof Card.Type
): Entry | "withheld" | undefined => {
  if (card.href === "[withheld]" || card.title.includes("[withheld]")) {
    return "withheld";
  }
  const link = URL.parse(card.href, storefront);
  if (
    !link ||
    link.origin !== storefront ||
    link.username ||
    link.password ||
    !card.title.trim() ||
    dropout.site.pages.includes(link.pathname) ||
    link.pathname === listSlug
  ) {
    return undefined;
  }
  const segments = link.pathname.split("/");
  // Even a numeric tooltip cannot supply an opening link for a redacted card.
  if (segments.includes("[withheld]")) {
    return "withheld";
  }
  if (!segments.slice(1).every((part) => /^[\w-]+$/u.test(part))) {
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
  return {
    item: {
      account,
      id,
      kind,
      plays_in: "Dropout",
      service: web.id,
      title: card.title,
      url: storefront + link.pathname,
    },
  };
};
