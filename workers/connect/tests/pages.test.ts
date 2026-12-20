import assert from "node:assert/strict";

import { test } from "vitest";

import { waitingPage as amazonPage } from "../src/amazon-route.ts";
import type { Account } from "../src/contracts.ts";
import { waitingPage as devicePage } from "../src/device-route.ts";
import {
  againPage,
  attemptPage,
  confirmPage,
  connectedPage,
  connectWebPage,
  deliverPage,
  donePage,
  dither,
  freeName,
  tidyName,
  failedPage,
  movedPage,
} from "../src/pages.ts";
import { waitingPage as pinPage } from "../src/pin-route.ts";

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

test("nothing a service or a person supplied reaches the page unescaped", () => {
  const hostile = '<script>alert("x")</script>';
  const pages = [
    connectedPage(hostile, account({ identity: { id: "1", name: hostile } })),
    failedPage(400, hostile, {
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

test("a linked key says it is linked and promises no renewal; a sign-in says it renews", () => {
  const linked = connectedPage(
    "Notes",
    account({ identity: { id: "1", name: "ada@example.com" } }),
    [],
    true,
    true
  ).body;
  assert.match(linked, /Linked as ada@example\.com/u);
  assert.doesNotMatch(linked, /renews by itself/u);
  const signedIn = connectedPage(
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

const params = { account: "main", service: "tasks" };

// A link or form to /connect itself, with or without a slash, a query or a fragment.
const OVERVIEW =
  /(?:href|action)\s*=\s*["'][^"']*\/connect\/?(?:[?#][^"']*)?["']/iu;

test("no page connect renders links to /connect or offers All accounts", () => {
  const waiting = {
    _tag: "Waiting",
    code: "A123",
    link: "https://login.example.com/code",
    name: "Shop",
  } as const;
  const rendered = {
    amazon: amazonPage(waiting),
    device: devicePage({ ...waiting, expiresAt: Date.UTC(2030, 0, 1) }),
    pin: pinPage({
      ...waiting,
      address: "https://login.example.com",
      service: "Shop",
    }),
    again: againPage(BASE, "Shop", "main", params),
    attempt: attemptPage(BASE, "Tasks", "tasks.example.com", "a1", true),
    confirm: confirmPage(BASE, "Tasks", "tasks.example.com", params),
    connectWeb: connectWebPage(BASE, "Shop", "main", params),
    connected: connectedPage("Tasks", account({})),
    deliver: deliverPage(BASE, {
      account: "main",
      bindings: [],
      identity: "ada@example.com",
      name: "Chat",
      offer: "o1",
      scopes: [],
      secret: "CHAT_TOKEN",
      worker: "slack",
    }),
    done: donePage("Tasks is connected", "It is signed in."),
    failed: failedPage(400, "That did not work.", {
      href: `${BASE}/connect/start?service=tasks&account=main`,
      label: "Try again",
    }),
    failedPlain: failedPage(404, "That service is not available."),
    key: connectedPage("Notes", account({}), [], true, true),
    moved: movedPage(
      BASE,
      [{ from: "a.example.com", name: "Tasks", to: "b.example.com" }],
      "c1",
      params
    ),
    partial: connectedPage("Office", account({}), ["Files", "Mail"]),
  };
  for (const [kind, { body }] of Object.entries(rendered)) {
    assert.doesNotMatch(body, OVERVIEW, kind);
    assert.doesNotMatch(body, /All accounts/u, kind);
  }
  assert.match(rendered.done.body, /Connections page in iii's console/u);
  assert.match(rendered.failed.body, /Connections page in iii's console/u);
  assert.match(rendered.connected.body, /Connections page in iii's console/u);
  assert.match(rendered.confirm.body, /close this tab/iu);
});
