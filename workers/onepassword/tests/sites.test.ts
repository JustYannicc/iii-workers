// On which pages a login may be offered: the item's own site, and nothing that only looks like it.
import assert from "node:assert/strict";

import { test } from "vitest";

import { pageAt, reaches } from "../src/sites.ts";
import type { Reach } from "../src/sites.ts";

const offered = (url: string, origin: string, reach: Reach = "exact") => {
  const page = pageAt(origin);
  return page !== undefined && reaches([{ reach, url }], page);
};

test("a login is offered on the very site its item names, however the item writes it", () => {
  for (const url of [
    "https://shop.example.com",
    "https://shop.example.com/login?next=%2F",
    "shop.example.com",
    "SHOP.example.com/login",
    "http://shop.example.com",
  ]) {
    assert.equal(offered(url, "https://shop.example.com"), true, url);
  }
  assert.equal(
    offered("https://nas.example.com:8443", "https://nas.example.com:8443"),
    true
  );
});

test("a look-alike, a neighbour, another port and plain http are not that site", () => {
  for (const [url, origin] of [
    ["https://example.com", "https://example.com.example.net"],
    ["https://example.com", "https://evil-example.com"],
    ["https://example.com", "https://examp1e.com"],
    // Cyrillic е: a different name once written as the network sees it.
    ["https://example.com", "https://xn--xampl-3veb.com"],
    ["https://example.com", "https://example.co"],
    ["https://example.com", "https://login.example.com"],
    ["https://example.com", "https://www.example.com"],
    ["https://example.com", "https://example.com:8443"],
    ["https://nas.example.com:8443", "https://nas.example.com"],
    ["https://example.com.example.net", "https://example.com"],
    ["https://example.com", "http://example.com"],
    ["https://localhost:3000", "http://localhost:3000"],
    ["ftp://example.com", "https://example.com"],
    ["", "https://example.com"],
  ] as const) {
    assert.equal(offered(url, origin), false, `${url} on ${origin}`);
    if (!/\/\/(?:login|www)\.example\.com/u.test(origin)) {
      assert.equal(offered(url, origin, "site"), false, `${url} on ${origin}`);
    }
  }
});

test("an item's own setting widens it to its whole site, or keeps it off", () => {
  assert.equal(
    offered("https://example.com", "https://login.example.com", "site"),
    true
  );
  // Two people's pages under one shared domain are two sites.
  assert.equal(
    offered("https://sam.github.io", "https://eve.github.io", "site"),
    false
  );
  assert.equal(
    offered("https://shop.co.uk", "https://evil.co.uk", "site"),
    false
  );
  assert.equal(
    offered("https://example.com", "https://example.com", "never"),
    false
  );
});

test("a website set to never keeps the item off it, beside one for the whole site", () => {
  const page = pageAt("https://login.example.com");
  assert.ok(page);
  const whole = { reach: "site", url: "https://example.com" } as const;
  assert.equal(reaches([whole], page), true);
  assert.equal(
    reaches(
      [whole, { reach: "never", url: "https://login.example.com" }],
      page
    ),
    false
  );
});

test("no spelling or port of a host gets around its never", () => {
  const websites = [
    { reach: "site", url: "https://example.com" },
    { reach: "site", url: "https://example.com:8443" },
    { reach: "never", url: "https://user.example.com" },
  ] as const;
  const user = "https://user.example.com";
  assert.equal(pageAt(`${user}.`), undefined);
  for (const origin of [user, `${user}:8443`]) {
    const page = pageAt(origin);
    assert.ok(page);
    assert.equal(reaches(websites, page), false, origin);
  }
});

test("only a bare origin over https, or http on this machine, is a page a login may go to", () => {
  assert.equal(pageAt("http://127.0.0.1:4100")?.port, "4100");
  assert.equal(offered("http://127.0.0.1:4100", "http://127.0.0.1:4100"), true);
  for (const origin of [
    "null",
    "",
    "file://",
    "about:blank",
    "https://example.com/",
    "https://sam@example.com",
    "http://shop.example.com",
    "chrome-extension://abc",
  ]) {
    assert.equal(pageAt(origin), undefined, origin);
  }
});

test("where the setting is not known, a leading www. makes no other site, and nothing else widens it", () => {
  for (const [url, origin, is] of [
    ["https://example.com", "https://www.example.com", true],
    ["https://www.example.com", "https://example.com", true],
    ["https://www.shop.example.com", "https://shop.example.com", true],
    ["https://example.com:8443", "https://www.example.com:8443", true],
    ["https://example.com", "https://www.example.com:8443", false],
    ["https://example.com", "https://login.example.com", false],
    ["https://example.com", "https://www.www.example.com", false],
    ["https://example.com", "https://www-example.com", false],
    // Whoever takes the name www at a shared domain has a page of their own there.
    ["https://github.io", "https://www.github.io", false],
    ["https://www.github.io", "https://github.io", false],
    ["https://co.uk", "https://www.co.uk", false],
  ] as const) {
    assert.equal(offered(url, origin, "unsaid"), is, `${url} on ${origin}`);
    // 1Password's own word for that very host stands.
    assert.equal(offered(url, origin, "exact"), false, `${url} on ${origin}`);
  }
});
