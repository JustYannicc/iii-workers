import { defineSite } from "web-sessions/site";
import type { Field, Step } from "web-sessions/site";

import manifest from "../package.json" with { type: "json" };

export const storefront = "https://watch.dropout.tv";
export const login = "/login";
export const browse = "/browse";
export const myList = "/my-list";
export const watching = "/continue-watching";
export const allSeries = "/series";
export const search = "/search";
/** A series' own page, and one of its seasons. */
export const seriesPath = (slug: string) => `/${slug}`;
export const seasonPath = (slug: string, season: number) =>
  `/${slug}/season:${season}`;

const loginTargets = [
  login,
  "login",
  "./login",
  storefront + login,
  `//${new URL(storefront).host}${login}`,
];
const loginSelector = (attribute: string) =>
  loginTargets
    .flatMap((target) => [
      `[${attribute}="${target}"]`,
      `[${attribute}^="${target}?"]`,
      `[${attribute}^="${target}#"]`,
      `[${attribute}^="${target}/"]`,
    ])
    .join(", ");
const guest = [
  ".signin-link, #login-form-email, #login-form-password, #signin-email-input, #signin-password-input",
  `a:is(${loginSelector("href")})`,
  `form:is(${loginSelector("action")})`,
].join(", ");
// The storefront's pages say on their body whether the session is signed in; the sign-in page does
// not. Browse opens for a visitor too, so the check never depends on what a viewer saved or watched.
const member = "body:is(.logged-in):not(.logged-out)";
// A local storefront for integration tests. The override can never name another public host.
const local = URL.parse(process.env.DROPOUT_SITE_ORIGIN ?? "");
const origin =
  local?.protocol === "http:" &&
  local.hostname === "127.0.0.1" &&
  local.port !== "" &&
  local.origin === process.env.DROPOUT_SITE_ORIGIN
    ? local.origin
    : storefront;

export const dropout = defineSite({
  endpoints: [],
  id: manifest.name,
  name: "Dropout",
  origins: [origin],
  // The last two are a series and one of its seasons: a pattern's star is a whole segment. Only a
  // visitor opens those, since one segment names the account's own pages too.
  pages: [login, browse, myList, watching, allSeries, search, "/*", "/*/*"],
  sign_in: {
    next: "#signin-email-submit",
    password: "#signin-password-input",
    path: login,
    submit: "#signin-password-submit",
    username: "#signin-email-input",
  },
  signed_in: { css: member, path: browse, signed_out: "body.logged-out" },
});

/** Whether a name can be a series', and is not one of the pages above. */
export const mayBeSeries = (slug: string) =>
  !dropout.site.pages.includes(seriesPath(slug));

const viewer = ".user-dropdown .user-profile-name:not(.user-profiles-list *)";
// A read includes non-rendered text. A wait uses the browser's visibility check.
export const visibleViewer = {
  do: "wait",
  target: {
    css: `${viewer}:not([hidden], [hidden] *, [aria-hidden=true], [aria-hidden=true] *)`,
  },
  timeout_ms: 500,
} as const;
const title = ".collection-title";
// Around the grid of a list, and of a season on the page of its series.
const container = ":is(.collection-container, .episode-container)";
const grid = `${container} ul.js-load-more-items-container`;
const more = ".js-load-more-link";
// Comes after the grid on every collection page: with it there, the cards have arrived too.
const footer = "footer.footer--site";
const anyCard = `${container} :is(.js-collection-item, .browse-item-link)`;
const cardLink = "a.browse-item-link";
const seasonMenu = "select.js-switch-season";

// An address of the storefront's is written with its host or without. Comparing it here, in the
// page, also works for one whose long name web-sessions withholds from what a read returns.
const isAt = (attribute: string, path: string) =>
  `:is([${attribute}="${path}"], [${attribute}="${storefront}${path}"])`;
const isUnder = (attribute: string, path: string) =>
  `:is([${attribute}^="${path}"], [${attribute}^="${storefront}${path}"])`;

type Fields = Readonly<Record<string, Field>>;

// A field reads only its first match. Count all matches, including hidden ones,
// without collecting the text of unrelated cards or menus.
const matches = (as: string, each: string) =>
  ({ as, do: "read", each, fields: {} }) as const;

/** Who the page is for. */
const standing = {
  member: {
    attr: "class",
    css: ".btn-logout-form, .user-dropdown, .child-profile-nav",
  },
  profile: { css: viewer },
  signedIn: { attr: "class", css: member },
  signedOut: { css: guest },
  visitor: { attr: "class", css: "body.logged-out" },
} as const;

/** What a run reads: the page it opens, then what is on it. */
export type Steps = readonly [Step, ...Step[]];

/** How a series' page links to its next one: for the cards alone, which its script puts below. */
const asPart = (next: string) => next.replace("?", "?html=1&");

/** A page of a collection: `next` is where its link to more leads, if it has one. */
export const collectionSteps = (
  path: string,
  next: string,
  cardFields: Fields = {}
): Steps => [
  { do: "go", path },
  {
    as: "page",
    do: "read",
    fields: {
      ...standing,
      // Where the site sends whoever asks for a series or a season it does not have.
      browse: { attr: "class", css: "body.browse-index" },
      card: { attr: "class", css: anyCard },
      follows: {
        attr: "href",
        css: `a${more}:is(${isAt("href", next)}, ${isAt("href", asPart(next))})`,
      },
      footer: { attr: "class", css: footer },
      title: { css: `h1${title}` },
    },
  },
  {
    as: "items",
    do: "read",
    each: `${grid} > *`,
    fields: {
      href: { attr: "href", css: cardLink },
      series: { attr: "href", css: `.item-type-series ${cardLink}` },
      title: { css: ".browse-item-title strong" },
      tooltip: { attr: "id", css: '[id^="collection-tooltip-"]' },
      ...cardFields,
    },
  },
  matches("viewers", viewer),
  matches("headings", title),
  matches("grids", grid),
  matches("links", more),
];

/** What the page of a series says of it: nothing when it is another page. */
const showStep = (slug: string): Step => ({
  as: "shows",
  do: "read",
  each: `body.collections-show.collection-${slug}`,
  fields: {
    description: { css: ".collection-description p" },
  },
});

/** The most seasons a menu is read for. */
const MOST_SEASONS = 60;

/** The season menu, its options by their place: a link only when it is one of this series'. */
export const seriesSteps = (slug: string): readonly Step[] => [
  showStep(slug),
  {
    as: "menus",
    do: "read",
    each: seasonMenu,
    fields: Object.fromEntries(
      Array.from({ length: MOST_SEASONS }, (_, index) => {
        const option = `option:nth-child(${index + 1})`;
        return [
          [`name_${index}`, { css: option }],
          [
            `link_${index}`,
            {
              attr: "value",
              css: `${option}${isUnder("value", `${seriesPath(slug)}/season:`)}`,
            },
          ],
        ] as const;
      }).flat()
    ),
  },
  matches("options", `${seasonMenu} option`),
];

/** Which season the page shows: `shown` only when it is the one asked for. */
export const seasonSteps = (slug: string, season: number): readonly Step[] => [
  showStep(slug),
  {
    as: "menus",
    do: "read",
    each: seasonMenu,
    fields: {
      shown: {
        attr: "value",
        css: `option[selected]${isAt("value", seasonPath(slug, season))}`,
      },
    },
  },
];

/** What web-sessions puts in place of what it withholds. */
export const WITHHELD = "[withheld]";
/** A link under a series whose long name was withheld, with that name back in it. */
export const withName = (link: string, slug: string) =>
  link.replace(
    `${seriesPath(WITHHELD)}/season:`,
    `${seriesPath(slug)}/season:`
  );

/** What a season's card says besides its link and title. `own` is its link when under this series. */
export const episodeFields = (slug: string) =>
  ({
    episode: { css: ".media-identifier.media-episode" },
    own: {
      attr: "href",
      css: `${cardLink}${isUnder("href", `${seriesPath(slug)}/season:`)}`,
    },
  }) satisfies Fields;

// Search is drawn by the page's own script after it loads. Its class names are generated around
// these words. A page that shows neither results nor that there are none is not recognised.
const app = "#search-react-app";
const results = `${app} ul[class*="search-results"]`;
const noResults = `${app} :is([class*="no-results" i], [class*="noresults" i], [class*="no_results" i])`;

export const searchSteps = (query: string): Steps => [
  // A lone surrogate cannot be encoded: it goes as the replacement character.
  {
    do: "go",
    path: `${search}?q=${encodeURIComponent(query.toWellFormed())}`,
  },
  {
    do: "wait",
    target: { css: `${results} > *, ${noResults}` },
    timeout_ms: 10_000,
  },
  {
    as: "page",
    do: "read",
    fields: {
      ...standing,
      index: { attr: "class", css: "body.search-index" },
      none: { attr: "class", css: noResults },
      said: { css: app },
    },
  },
  {
    as: "items",
    do: "read",
    each: `${results} > *`,
    fields: {
      href: { attr: "href", css: ".browse-item-title a" },
      // A card can cut its title short; its tooltip has the whole one.
      full: { css: ".tooltip-item-title strong" },
      series: { attr: "href", css: ".item-type-series .browse-item-title a" },
      short: { css: ".subtext-container .truncate" },
    },
  },
  matches("viewers", viewer),
  matches("grids", results),
];
