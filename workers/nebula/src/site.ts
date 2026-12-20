import { defineSite } from "web-sessions/site";

import manifest from "../package.json" with { type: "json" };
import { home, login } from "./service.ts";

export const watchLater = {
  kind: "video",
  link: /^\/videos\/[\w-]+$/u,
  empty: "Videos added to Watch Later will appear here",
  id: "watch-later",
  name: "Watch Later",
  path: "/library/watch-later",
} as const;
export const channels = {
  kind: "other",
  link: /^\/[\w-]+$/u,
  empty: "Followed channels will appear here",
  id: "followed-channels",
  name: "Followed Channels",
  path: "/library/followed-channels",
} as const;
export const episodes = {
  kind: "episode",
  link: /^\/[\w-]+\/[\w-]+$/u,
  empty: "Saved episodes will appear here",
  id: "saved-podcast-episodes",
  name: "Saved Episodes",
  path: "/library/saved-episodes",
} as const;
export const podcasts = {
  kind: "other",
  link: channels.link,
  empty: "Followed podcasts will appear here",
  id: "followed-podcasts",
  name: "Followed Podcasts",
  path: "/library/followed-podcasts",
} as const;

export type LibraryPage =
  | typeof watchLater
  | typeof episodes
  | typeof channels
  | typeof podcasts;

// Nebula routes these sections before its generic creator and episode routes.
const sections = new Set([
  "account",
  "app-callback",
  "beta",
  "explore",
  "faq",
  "gift",
  "join",
  "library",
  "link",
  "linktv",
  "login",
  "magic-link",
  "my-shows",
  "myshows",
  "privacy",
  "redeem",
  "releases",
  "search",
  "set-password",
  "settings",
  "sign-in",
  "signin",
  "suggest",
  "terms",
  "verify-email",
  "videos",
  "watch-later",
]);

export const isItemLink = (page: LibraryPage, path: string) => {
  if (!page.link.test(path)) {
    return false;
  }
  if (page === watchLater) {
    return true;
  }
  const [, root, slug] = path.toLowerCase().split("/");
  return (
    !sections.has(root ?? "") &&
    !(root === "classes" && slug === "all") &&
    slug !== "latest"
  );
};

export const explore = "/explore/";
export const row = "main [role=listitem]";
export const cardTitle = "h3[data-thumbnail-title]";
export const emptyMessage = `main div:has(> a[href^='${explore}']) > div:nth-child(2)`;
export const loginForm = "#input-password";
// The session probe accepts a signed-in match even if it also sees the login form.
const withoutLogin = `:root:not(:has(${loginForm}))`;
export const libraryLink = "a[href='/library']";

// A local stand-in also requires web-sessions to allow loopback.
const local = URL.parse(process.env.NEBULA_SITE_ORIGIN ?? "");
const site =
  local?.protocol === "http:" &&
  local.hostname === "127.0.0.1" &&
  local.port !== "" &&
  local.href === `${local.origin}/`
    ? local.origin
    : home;

// The Library renders the lists itself. The worker requests no JSON endpoints.
export const nebula = defineSite({
  endpoints: [],
  id: manifest.name,
  name: "Nebula",
  origins: [site],
  pages: [
    "/",
    login,
    "/library",
    watchLater.path,
    channels.path,
    episodes.path,
    podcasts.path,
  ],
  sign_in: {
    password: loginForm,
    path: login,
    submit: "form:has(#input-password) button:not([type=button])",
    username: "#input-email",
  },
  // Watch Later renders these only after loading. Navigation can appear before expiry is checked.
  signed_in: {
    css: `${withoutLogin} ${row} a[href] > ${cardTitle}, ${withoutLogin} ${emptyMessage}`,
    path: watchLater.path,
  },
});
