// What an MCP server's account is called on the page, and the label the page picks for a new one:
// never a label nobody typed, never the same title twice.
import assert from "node:assert/strict";

import { test } from "vitest";

import { mcpTitles } from "../src/mcp-titles.ts";
import { freeName, isOwnLabel } from "../src/own-label.ts";
import { freeLabel } from "../ui/src/mcp-accounts.ts";

const titles = (
  accounts: readonly { readonly label: string; readonly title?: string }[]
) => Object.fromEntries(mcpTitles("Cloudflare", accounts));

test("the first free label is main, then main-2, main-3", () => {
  assert.equal(freeName([]), "main");
  assert.equal(freeName(["work"]), "main");
  assert.equal(freeName(["main", "main-3"]), "main-2");
  assert.equal(freeName(["main", "main-2", "main-3"]), "main-4");
});

test("only labels nobody typed are connect's own", () => {
  for (const label of ["main", "main-2", "main-14", "account-3"]) {
    assert.ok(isOwnLabel(label), label);
  }
  for (const label of ["work", "main-", "main-office", "account", "my-main"]) {
    assert.ok(!isOwnLabel(label), label);
  }
});

test("a label the server's name leaves no room for is not offered", () => {
  assert.equal(freeLabel("cloudflare", ["main"]), "main-2");
  // <service>-<label> holds 24 characters.
  assert.equal(freeLabel("a".repeat(19), []), "main");
  assert.equal(freeLabel("a".repeat(20), []), null);
  assert.equal(freeLabel("a".repeat(19), ["main"]), null);
});

test("an account nobody named is the service's name, numbered from the second on", () => {
  assert.deepEqual(titles([{ label: "main" }]), { main: "Cloudflare" });
  assert.deepEqual(
    titles([{ label: "main" }, { label: "main-10" }, { label: "main-2" }]),
    {
      main: "Cloudflare",
      "main-10": "Cloudflare 10",
      "main-2": "Cloudflare 2",
    }
  );
});

test("removing the first account and adding one again moves no title to another account", () => {
  assert.deepEqual(titles([{ label: "main-2" }]), {
    "main-2": "Cloudflare 2",
  });
  assert.deepEqual(titles([{ label: "main" }, { label: "main-2" }]), {
    main: "Cloudflare",
    "main-2": "Cloudflare 2",
  });
});

test("a name the person gave is the title, and so is a label they typed", () => {
  assert.deepEqual(
    titles([
      { label: "main", title: "Office" },
      { label: "work" },
      { label: "home", title: "Private" },
    ]),
    { home: "Private", main: "Office", work: "work" }
  );
});

test("a number somebody's own name uses is passed over", () => {
  assert.deepEqual(
    titles([
      { label: "main" },
      { label: "main-2" },
      { label: "work", title: "Cloudflare 2" },
    ]),
    { main: "Cloudflare", "main-2": "Cloudflare 3", work: "Cloudflare 2" }
  );
});
