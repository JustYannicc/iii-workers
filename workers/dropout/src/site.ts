import { defineSite } from "web-sessions/site";

import manifest from "../package.json" with { type: "json" };

export const storefront = "https://watch.dropout.tv";
export const login = "/login";
export const browse = "/browse";
export const myList = "/my-list";
export const watching = "/continue-watching";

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
  pages: [login, browse, myList, watching],
  sign_in: {
    next: "#signin-email-submit",
    password: "#signin-password-input",
    path: login,
    submit: "#signin-password-submit",
    username: "#signin-email-input",
  },
  signed_in: { css: member, path: browse, signed_out: "body.logged-out" },
});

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
const grid = ".collection-container ul.js-load-more-items-container";
const more = ".js-load-more-link";
// Comes after the grid on every list page: with it there, the cards have arrived too.
const footer = "footer.footer--site";
const anyCard =
  ".collection-container :is(.js-collection-item, .browse-item-link)";

// A field reads only its first match. Count all matches, including hidden ones,
// without collecting the text of unrelated cards or menus.
const matches = (as: string, each: string) =>
  ({ as, do: "read", each, fields: {} }) as const;

export const collectionSteps = (path: string) =>
  [
    { do: "go", path },
    {
      as: "page",
      do: "read",
      fields: {
        card: { attr: "class", css: anyCard },
        footer: { attr: "class", css: footer },
        member: {
          attr: "class",
          css: ".btn-logout-form, .user-dropdown, .child-profile-nav",
        },
        next: { attr: "href", css: `a${more}` },
        profile: { css: viewer },
        visitor: { attr: "class", css: "body.logged-out" },
        signedIn: { attr: "class", css: member },
        signedOut: {
          css: guest,
        },
        title: { css: `h1${title}` },
      },
    },
    {
      as: "items",
      do: "read",
      each: `${grid} > *`,
      fields: {
        href: { attr: "href", css: "a.browse-item-link" },
        series: { attr: "href", css: ".item-type-series a.browse-item-link" },
        title: { css: ".browse-item-title strong" },
        tooltip: { attr: "id", css: '[id^="collection-tooltip-"]' },
      },
    },
    matches("viewers", viewer),
    matches("headings", title),
    matches("grids", grid),
    matches("links", more),
  ] as const;
