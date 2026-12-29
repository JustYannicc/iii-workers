// Which request a person copies from their own browser, by what a site's description says of its token.
import assert from "node:assert/strict";

import { test } from "vitest";

import { broughtLine } from "../src/brought-line.ts";
import type { Site } from "../src/contracts.ts";
import { shop } from "./unconfirmed-world.ts";

type Auth = NonNullable<NonNullable<Site["apis"]>[number]["auth"]>[number];
type TokenAuth = Extract<Auth, { readonly token: unknown }>;

const LOGIN = "https://login.example.com";
const PAGES = "https://shop.example.com";
const token: TokenAuth = {
  header: "authorization",
  token: {
    method: "GET",
    origin: LOGIN,
    path: "/session/access-token?preset=shop&silent=true",
  },
};
const siteWith = (...auth: readonly Auth[]): Site => ({
  ...shop,
  apis: [{ auth, origin: LOGIN }],
  origins: [PAGES],
});

test("a token fetched from a host of its own is the line to copy, without its query", () => {
  assert.deepEqual(broughtLine(siteWith(token)), {
    host: "login.example.com",
    name: "access-token",
  });
});

test.each<[string, Site]>([
  ["no API", { ...shop, apis: [] }],
  ["a header from the page's storage", shop],
  ["a visitor's token", siteWith({ ...token, only: "visitor" })],
  [
    "a token from where its pages are",
    siteWith({
      ...token,
      token: { method: "GET", origin: PAGES, path: "/token" },
    }),
  ],
  [
    "a token traded for a one-use code",
    siteWith({
      ...token,
      token: {
        ...token.token,
        code_from: {
          back: "/back",
          field: "url",
          path: "/authorize",
          provider: LOGIN,
        },
      },
    }),
  ],
  [
    "an address without a name",
    siteWith({ ...token, token: { ...token.token, path: "/" } }),
  ],
])("%s names no line", (_what, site) => {
  assert.equal(broughtLine(site), undefined);
});
