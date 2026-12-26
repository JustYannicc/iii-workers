// Dropout's public pages as a visitor gets them: the series, a series on one of its seasons,
// Browse, and the search page once its script has drawn it.
import { storefront } from "../src/site.ts";

const body = (classes: string, html: string) =>
  `<body class="logged-out ${classes}">${html}</body>`;

const footer = '<footer class="footer--site"></footer>';

export const moreLink = (path: string) =>
  `<a class="js-load-more-link" href="${path}">Show more</a>`;

export const gridOf = (cards: string, more = "", around = "collection") =>
  `<section class="${around}-container"><ul class="js-load-more-items-container">${cards}</ul>${more}</section>`;

const cardOf = (kind: string, title: string, href: string, below: string) =>
  `<li class="js-collection-item item-type-${kind}"><a class="browse-item-link" href="${storefront}${href}"></a><div class="browse-item-title"><strong>${title}</strong></div><div class="browse-item-subtext">${below}</div></li>`;

export const seriesCard = (title: string, slug: string) =>
  cardOf(
    "series",
    title,
    `/${slug}`,
    '<span class="media-count">5 seasons</span>'
  );

export const episodeCard = (number: number, title: string, href: string) =>
  cardOf(
    "video",
    title,
    href,
    `<span class="media-identifier media-episode">Episode ${number}</span>`
  );

/** A video among the episodes that is none: behind the scenes, a trailer. */
export const extraCard = (title: string, href: string) =>
  cardOf(
    "video",
    title,
    href,
    '<span class="media-identifier media-episode"> </span>'
  );

export const seriesPage = (
  cards: string,
  { more = "" }: { more?: string } = {}
) =>
  body(
    "collections collections-dynamic-collection collection-series",
    `<h1 class="collection-title">Series</h1>${gridOf(cards, more)}${footer}`
  );

export const seasonMenu = (
  slug: string,
  seasons: readonly number[],
  shown = seasons[0]
) =>
  `<select class="js-switch-season">${seasons
    .map(
      (season) =>
        `<option value="${storefront}/${slug}/season:${season}"${season === shown ? " selected" : ""}>Season ${season}</option>`
    )
    .join("")}</select>`;

export const showPage = (
  slug: string,
  {
    cards,
    menu,
    more = "",
    title = "Sample Show",
  }: {
    cards: string;
    menu: string;
    more?: string;
    title?: string;
  }
) =>
  body(
    `collections collections-show collection-${slug}`,
    `<h1 class="collection-title">${title}</h1><div class="collection-description"><p> A show about samples. </p></div>${menu}${gridOf(cards, more, "episode")}${footer}`
  );

/** Where the site sends whoever asks for what it does not have. It has cards of its own. */
export const browsePage = () =>
  body(
    "browse browse-index sites",
    `${gridOf(seriesCard("Somewhere Else", "somewhere-else"))}${footer}`
  );

export const toBrowse = { redirect: "/browse" };

export const foundCard = (
  kind: "series" | "video",
  { full, href, short }: { full?: string; href: string; short: string }
) =>
  `<li class="search-result-${kind === "series" ? "collection" : "video"}"><div class="browse-item-card item-type-${kind}"><div class="subtext-container"><div class="browse-item-title"><a href="${href}"><span class="truncate">${short}</span></a></div><div class="browse-item-subtext">8 seasons</div></div>${full === undefined ? "" : `<div class="tooltip-item-title"><strong>${full}</strong></div>`}</div></li>`;

export const foundList = (cards: string) =>
  `<ul class="SearchResults-module__search-results___x1">${cards}</ul>`;

export const noneFound = (says: string) =>
  `<div class="SearchResults-module__no-results___x2">${says}</div>`;

export const searchPage = (drawn: string) =>
  body("search-index", `<div id="search-react-app">${drawn}</div>`);
