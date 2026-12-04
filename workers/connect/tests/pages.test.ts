import assert from "node:assert/strict";
import { test } from "node:test";

import type { Account } from "../src/contracts.ts";
import {
  connectedPage,
  dither,
  failedPage,
  freeName,
  homePage,
  tidyName,
} from "../src/pages.ts";

const account = (over: Partial<Account>): Account => ({
  account: "main",
  connected_at: "2026-01-01T00:00:00.000Z",
  default: true,
  identity: { id: "1", name: "ada@example.com" },
  scopes: [],
  service: "tasks",
  sign_in_url: "http://127.0.0.1:3111/connect/start?service=tasks&account=main",
  status: "connected",
  ...over,
});

const BASE = "https://engine.example.com";

await test("the accounts page offers each service and marks the account that needs a person", () => {
  const { body } = homePage(
    BASE,
    [
      {
        accounts: [
          account({}),
          account({
            account: "work",
            default: false,
            reason: "Tasks no longer accepts the saved sign-in.",
            status: "needs_sign_in",
          }),
        ],
        id: "tasks",
        name: "Tasks",
      },
    ],
    false
  );
  assert.match(body, /Connect another Tasks/u);
  assert.match(body, /Connected · ada@example\.com · default/u);
  assert.match(
    body,
    /Needs you\. Tasks no longer accepts the saved sign-in\./u
  );
  assert.match(body, /Sign in again/u);
  assert.match(body, /value="main-2"/u, "suggests a name nobody has taken");
  assert.match(
    body,
    /action="https:\/\/engine\.example\.com\/connect\/start"/u
  );
  assert.doesNotMatch(body, /public_url/u);
});

await test("an engine without a public address says its links only open on its own machine", () => {
  assert.match(
    homePage(BASE, [], true).body,
    /only open in a browser on the engine's own machine/u
  );
  assert.match(
    homePage(BASE, [], true).body,
    /Nothing is set up to connect yet/u
  );
});

await test("nothing a service or a person supplied reaches the page unescaped", () => {
  const hostile = '<script>alert("x")</script>';
  const pages = [
    homePage(
      BASE,
      [
        {
          accounts: [
            account({ identity: { id: "1", name: hostile }, reason: hostile }),
          ],
          id: "tasks",
          name: hostile,
        },
      ],
      false
    ),
    connectedPage(
      BASE,
      hostile,
      account({ identity: { id: "1", name: hostile } })
    ),
    failedPage(BASE, 400, hostile, {
      href: `${BASE}/x"onmouseover="y`,
      label: hostile,
    }),
  ];
  for (const { body, headers } of pages) {
    assert.doesNotMatch(body, /<script|"onmouseover=/u);
    assert.match(
      headers["content-security-policy"] ?? "",
      /default-src 'none'/u
    );
  }
});

await test("names for new accounts do not collide, and typed names are tidied", () => {
  assert.equal(freeName([]), "main");
  assert.equal(freeName(["main"]), "main-2");
  assert.equal(freeName(["main", "main-2", "work"]), "main-3");
  assert.equal(tidyName("  My Work "), "my-work");
  assert.equal(tidyName("Ünïcode!"), "n-code");
  assert.equal(tidyName("---"), "");
});

await test("dither turns density into Bayer cells", () => {
  assert.equal(
    dither(4, 4, 1, () => 0),
    ""
  );
  assert.equal(dither(4, 4, 1, () => 1).split("M").length - 1, 16);
  assert.equal(dither(4, 4, 1, () => 0.5).split("M").length - 1, 8);
});
