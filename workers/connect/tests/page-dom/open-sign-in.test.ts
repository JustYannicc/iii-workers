// @vitest-environment happy-dom
// A website sign-in left open: the row says so from what connect keeps, whichever window asks and
// whatever this page remembers, and offers nothing that would end it.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import type { Account } from "../../ui/src/suites.ts";
import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";

const site = "network";

interface World {
  open: boolean;
  status: Account["status"];
}

/** Connections opened afresh while the account's sign-in is open; `open` false once it ended. */
const opened = async (tab?: string, checking = false) => {
  const world: World = { open: true, status: "needs_sign_in" };
  const reply = answers([]);
  const finished: unknown[] = [];
  const client = fakeConsole((id, payload) => {
    if (id === "connect::services::list") {
      return {
        services: [{ ...service(site, "Network", "web"), accounts: ["main"] }],
      };
    }
    if (id === "connect::accounts::list") {
      const {
        key_unchecked: _unchecked,
        identity_unknown: _unknown,
        ...account
      } = keyAccount(site, "main");
      const row: Account = {
        ...account,
        proof: world.status === "connected" ? "proved" : "none",
        reason: "It has not been signed in yet.",
        status: world.status,
      };
      const signingIn = tab === undefined ? {} : { tab };
      return {
        accounts: [world.open ? { ...row, signing_in: signingIn } : row],
      };
    }
    if (id === "connect::accounts::web-continue") {
      finished.push(payload);
      if (checking) {
        return { checking: true, continued: false };
      }
      world.open = false;
      world.status = "connected";
      return { continued: true };
    }
    return reply(id, payload);
  });
  const page = await mountConnections(client, { panels: true });
  const list = searchList(page.container);
  list.find("Network");
  const text = () => list.list()?.textContent ?? "";
  await vi.waitFor(() => {
    assert.match(text(), /Network/u);
  });
  return { finished, page, text };
};

/** What the account's menu offers. */
const menu = async (page: Awaited<ReturnType<typeof opened>>["page"]) => {
  await page.press("More for Network at Network");
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
    (item) => item.textContent
  );
};

test("a page opened while a sign-in waits says so and offers to finish it, never another one", async () => {
  const { finished, page, text } = await opened("tab-1");
  assert.match(text(), /Waiting for you to sign in/u);
  assert.doesNotMatch(text(), /Needs sign-in|has not been signed in yet/u);
  assert.doesNotMatch(text(), /Sign in again|Reconnect/u);
  await page.press("Open the sign-in tab of Network at Network");
  assert.deepEqual(page.opened, [
    { context: { sessionId: "tab-1" }, pageId: "browser" },
  ]);
  await page.press("I'm signed in: Network at Network");
  assert.deepEqual(finished, [{ account: "main", service: site }]);
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.match(text(), /Connected/u);
  });
  assert.doesNotMatch(text(), /Waiting for you|I'm signed in/u);
});

test("without a known tab the row still lets the person say they are signed in", async () => {
  const { text } = await opened();
  assert.match(text(), /I'm signed in/u);
  assert.doesNotMatch(text(), /Open the tab/u);
});

test("while the site is still being asked the row goes on saying the sign-in is open", async () => {
  const { finished, page, text } = await opened("tab-1", true);
  await page.press("I'm signed in: Network at Network");
  await page.press("I'm signed in: Network at Network");
  assert.equal(finished.length, 2);
  assert.match(text(), /Waiting for you to sign in/u);
  assert.match(text(), /Open the tab/u);
  assert.doesNotMatch(text(), /Needs sign-in|Stop waiting/u);
  const items = await menu(page);
  assert.ok(items.includes("Start the sign-in over"));
});

test("a sign-in whose tab no longer works can be started over from the account's menu", async () => {
  const { page } = await opened("tab-1");
  const items = await menu(page);
  assert.ok(items.includes("Start the sign-in over"));
  assert.ok(!items.includes("Reconnect"));
});
