import assert from "node:assert/strict";

import { test } from "vitest";

import type { Account } from "../src/contracts.ts";
import {
  connectedPage,
  dither,
  failedPage,
  freeName,
  homePage,
  movedPage,
  tidyName,
} from "../src/pages.ts";

const account = (over: Partial<Account>): Account => ({
  account: "main",
  connected_at: "2026-01-01T00:00:00.000Z",
  default: true,
  identity: { id: "1", name: "ada@example.com" },
  labels: [],
  named: false,
  scopes: [],
  service: "tasks",
  services: ["tasks"],
  sign_in_url: "http://127.0.0.1:3111/connect/start?service=tasks&account=main",
  status: "connected",
  ...over,
});

const BASE = "https://engine.example.com";

test("the accounts page offers each service and marks the account that needs a person", () => {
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
        needsSetUp: false,
        services: [{ id: "tasks", name: "Tasks" }],
        takes: "sign_in",
      },
    ],
    false
  );
  assert.match(body, /Connect another Tasks/u);
  assert.doesNotMatch(
    body,
    /type="checkbox"/u,
    "one service has nothing to pick"
  );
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

test("a suite offers each of its services, and turns on one an account lacks with a click", () => {
  const { body } = homePage(
    BASE,
    [
      {
        accounts: [account({ service: "office", services: ["mail"] })],
        id: "office",
        name: "Office",
        needsSetUp: false,
        services: [
          { id: "files", name: "Files" },
          { id: "mail", name: "Mail" },
        ],
        takes: "sign_in",
      },
    ],
    false
  );
  assert.match(body, /name="on\.files" value="1" checked/u);
  assert.match(body, /name="on\.mail" value="1" checked/u);
  assert.match(body, /Connected · ada@example\.com · default · Mail/u);
  assert.match(
    body,
    /href="[^"]*service=files&amp;account=main">Turn on Files/u
  );
  assert.doesNotMatch(body, /Turn on Mail/u);
});

test("a suite nobody can sign in to yet says so instead of offering a button", () => {
  const { body } = homePage(
    BASE,
    [
      {
        accounts: [],
        id: "office",
        name: "Office",
        needsSetUp: true,
        services: [{ id: "mail", name: "Mail" }],
        takes: "sign_in",
      },
    ],
    false
  );
  assert.match(body, /Whoever runs this engine sets up its app once/u);
  assert.doesNotMatch(body, /connect\/start/u);
});

test("an Amazon device sign-in is one button, and an account that needs it says sign in again", () => {
  const { body } = homePage(
    BASE,
    [
      {
        accounts: [
          account({
            account: "us",
            reason: "Amazon no longer accepts this device.",
            service: "audible-app",
            services: ["audible-app"],
            status: "needs_sign_in",
          }),
        ],
        id: "audible-app",
        name: "Audible",
        needsSetUp: false,
        services: [{ id: "audible-app", name: "Audible" }],
        signInWith: "Amazon",
        takes: "sign_in",
      },
    ],
    false
  );
  assert.match(body, />Sign in with Amazon</u);
  assert.match(body, />Sign in again</u);
  assert.doesNotMatch(body, /name="secret"/u);
});

test("a service that takes a key asks where the key is kept, never for the key", () => {
  const { body } = homePage(
    BASE,
    [
      {
        accounts: [],
        id: "notes",
        name: "Notes",
        needsSetUp: false,
        services: [{ id: "notes", name: "Notes" }],
        takes: "key",
      },
    ],
    false
  );
  assert.match(body, /action="https:\/\/engine\.example\.com\/connect\/link"/u);
  assert.match(body, /name="secret"/u);
  assert.match(body, /secret:\/\/NOTES_KEY/u);
  assert.doesNotMatch(body, /type="password"/u);
});

test("an engine without a public address says its links only open on its own machine", () => {
  assert.match(
    homePage(BASE, [], true).body,
    /only open in a browser on the engine's own machine/u
  );
  assert.match(
    homePage(BASE, [], true).body,
    /Nothing is set up to connect yet/u
  );
});

test("nothing a service or a person supplied reaches the page unescaped", () => {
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
          needsSetUp: false,
          services: [{ id: "tasks", name: hostile }],
          takes: "sign_in",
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

test("names for new accounts do not collide, and typed names are tidied", () => {
  assert.equal(freeName([]), "main");
  assert.equal(freeName(["main"]), "main-2");
  assert.equal(freeName(["main", "main-2", "work"]), "main-3");
  assert.equal(tidyName("  My Work "), "my-work");
  assert.equal(tidyName("Ünïcode!"), "n-code");
  assert.equal(tidyName("---"), "");
});

test("dither turns density into Bayer cells", () => {
  assert.equal(
    dither(4, 4, 1, () => 0),
    ""
  );
  assert.equal(dither(4, 4, 1, () => 1).split("M").length - 1, 16);
  assert.equal(dither(4, 4, 1, () => 0.5).split("M").length - 1, 8);
});

test("a service whose address is each account's own asks for it on the page", () => {
  const { body } = homePage(
    BASE,
    [
      {
        accounts: [],
        id: "desk",
        name: "Desk",
        needsSetUp: false,
        services: [{ id: "desk", name: "Desk" }],
        site: { example: "acme", name: "Your Desk subdomain" },
        takes: "sign_in",
      },
    ],
    false
  );
  assert.match(
    body,
    /Your Desk subdomain, such as acme<input[^>]*name="site" required/u
  );
});

test("a product few accounts need is left unticked", () => {
  const { body } = homePage(
    BASE,
    [
      {
        accounts: [],
        id: "office",
        name: "Office",
        needsSetUp: false,
        services: [
          { id: "admin", name: "Admin", optIn: true },
          { id: "mail", name: "Mail" },
        ],
        takes: "sign_in",
      },
    ],
    false
  );
  assert.match(body, /name="on\.admin" value="1">/u);
  assert.match(body, /name="on\.mail" value="1" checked>/u);
});

test("a linked key says it is linked and promises no renewal; a sign-in says it renews", () => {
  const linked = connectedPage(
    BASE,
    "Notes",
    account({ identity: { id: "1", name: "ada@example.com" } }),
    [],
    true,
    true
  ).body;
  assert.match(linked, /Linked as ada@example\.com/u);
  assert.doesNotMatch(linked, /renews by itself/u);
  const signedIn = connectedPage(
    BASE,
    "Notes",
    account({ identity: { id: "1", name: "ada@example.com" } })
  ).body;
  assert.match(signedIn, /Signed in as ada@example\.com/u);
  assert.match(signedIn, /renews by itself/u);
});

test("the sign-in page labels the media origins separately from the API", () => {
  const api = "https://api.example.com";
  const old = "https://old.example.com";
  const media = "https://media.example.com";
  const files = "https://files.example.com";
  const { body } = movedPage(
    BASE,
    [
      {
        name: "Photos",
        from: `${api} ${old}`,
        to: `${api} ${files} ${media}`,
      },
    ],
    "confirmed",
    {}
  );
  assert.ok(
    body.includes(`Photos moved to ${api} (media at ${files}, ${media})`)
  );
  assert.ok(body.includes(`from <code>${api} (media at ${old})</code>`));
  assert.ok(body.includes('name="confirm" value="confirmed"'));
});

test("an Identity Center sign-in's region is not required on the form: a regional start URL names it", () => {
  const { body } = homePage(
    BASE,
    [
      {
        accounts: [],
        id: "aws",
        name: "AWS",
        needsSetUp: false,
        services: [{ id: "aws", name: "AWS" }],
        site: {
          example: "example.awsapps.com",
          name: "SSO Start URL from Access keys in the AWS access portal",
          region: "SSO Region",
        },
        takes: "sign_in",
      },
    ],
    false
  );
  const region = /<input id="region-aws"[^>]*>/u.exec(body)?.[0] ?? "";
  assert.ok(region !== "", "the form asks for the region");
  assert.doesNotMatch(region, /required/u);
});
