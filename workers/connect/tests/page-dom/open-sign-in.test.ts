// @vitest-environment happy-dom
// A website sign-in left open: the row says so from what connect keeps, whichever window asks and
// whatever this page remembers, and offers nothing that would end it.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import {
  dialogButtons,
  dialogText,
  menuOf,
  pressInDialog,
  pressInMenu,
} from "./one-dialog.ts";

const site = "network";

interface SigningIn {
  first?: true;
  id: string;
  tab?: string;
}

/** Connections opened afresh while the account's sign-in is open; `open` false once it ended. */
const opened = async ({
  checking = false,
  first = false,
  tab,
  works = false,
}: {
  readonly checking?: boolean;
  /** Whether this sign-in made the account. */
  readonly first?: boolean;
  readonly tab?: string;
  /** Whether the account's session from before still works. */
  readonly works?: boolean;
} = {}) => {
  const world = {
    kept: true,
    open: true,
    status: works ? "connected" : "needs_sign_in",
  };
  const reply = answers([]);
  const finished: unknown[] = [];
  const removed: unknown[] = [];
  const cancelled: unknown[] = [];
  const started: unknown[] = [];
  const client = fakeConsole((id, payload) => {
    if (id === "connect::services::list") {
      return {
        services: [
          {
            ...service(site, "Network", "web"),
            accounts: world.kept ? ["main"] : [],
          },
        ],
      };
    }
    if (id === "connect::accounts::list") {
      const {
        key_unchecked: _unchecked,
        identity_unknown: _unknown,
        ...account
      } = keyAccount(site, "main");
      // Connect drops the reason once the account connects.
      const row =
        world.status === "connected"
          ? { ...account, proof: "proved" }
          : {
              ...account,
              reason: "It has not been signed in yet.",
              status: world.status,
            };
      const signingIn: SigningIn = { id: "sign-in-1" };
      if (tab !== undefined) {
        signingIn.tab = tab;
      }
      if (first) {
        signingIn.first = true;
      }
      const listed = world.open ? { ...row, signing_in: signingIn } : row;
      return { accounts: world.kept ? [listed] : [] };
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
    if (id === "connect::accounts::remove") {
      removed.push(payload);
      world.kept = false;
      return { account: "main", removed: true, service: site };
    }
    if (id === "connect::accounts::web-cancel") {
      cancelled.push(payload);
      // As connect decides it: only a sign-in that is still open goes, with its account.
      const ended = world.open && world.status !== "connected";
      world.kept = !ended;
      return { cancelled: ended };
    }
    if (id === "connect::accounts::web-sign-in") {
      started.push(payload);
      return {
        account: "main",
        attempt: "try-2",
        state: "signing_in",
        tab: "tab-2",
      };
    }
    if (id === "connect::accounts::attempt") {
      return { service: site, state: "waiting" };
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
  return { cancelled, client, finished, page, removed, started, text, world };
};

const FINISH = "I'm signed in to Network";
const OVER = "Try the Network sign-in again";
const CANCEL = "Cancel the Network sign-in";

test("a page opened while a sign-in waits says so and offers to finish it, never another one", async () => {
  const { finished, page, text } = await opened({ tab: "tab-1" });
  assert.match(text(), /Sign in at Network in the tab that opened/u);
  assert.doesNotMatch(text(), /has not been signed in yet/u);
  // Nothing beside it starts another.
  assert.equal(
    [...page.container.querySelectorAll("li button")].some(
      ({ textContent }) => textContent === "Sign in again"
    ),
    false
  );
  await page.press("Open the tab of the Network sign-in");
  assert.deepEqual(page.opened, [
    { context: { sessionId: "tab-1" }, pageId: "browser" },
  ]);
  await page.press(FINISH);
  assert.deepEqual(finished, [{ account: "main", service: site }]);
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.match(text(), /Connected/u);
  });
  assert.doesNotMatch(text(), /in the tab that opened|I'm signed in/u);
});

test("without a known tab the row still lets the person say they are signed in", async () => {
  const { text } = await opened();
  assert.match(text(), /I'm signed in/u);
  assert.doesNotMatch(text(), /Open the tab/u);
});

test("while the site is still being asked the row goes on saying the sign-in is open", async () => {
  const { finished, page, text } = await opened({
    checking: true,
    tab: "tab-1",
  });
  await page.press(FINISH);
  await page.press(FINISH);
  assert.equal(finished.length, 2);
  assert.match(text(), /in the tab that opened/u);
  assert.match(text(), /Open the tab/u);
  assert.equal(page.button(OVER).disabled, false);
});

for (const [where, press] of [
  [
    "its row",
    async (page: { press: (label: string) => Promise<void> }) => {
      await page.press(OVER);
    },
  ],
  [
    "the account's menu",
    async (page: { press: (label: string) => Promise<void> }) => {
      await pressInMenu(page.press, "Account at Network", "Sign in again");
    },
  ],
] as const) {
  test(`a sign-in whose tab no longer works can be started over from ${where}`, async () => {
    const { page, started } = await opened({ tab: "tab-1" });
    await press(page);
    assert.deepEqual(started, [
      { account: "main", again: true, service: site },
    ]);
    await vi.waitFor(() => {
      assert.deepEqual(page.opened.at(-1), {
        context: { sessionId: "tab-2" },
        pageId: "browser",
      });
    });
  });
}

test("the menu of an account that is signing in has the same entries as any other", async () => {
  const { page } = await opened({ tab: "tab-1" });
  assert.deepEqual(await menuOf(page.press, "Account at Network"), [
    "Rename",
    "Sign in again",
    "What it may do",
    "Limits",
    "Remove",
  ]);
});

test("Add account starts no second sign-in beside an open one, and says why", async () => {
  const { page, started, text } = await opened({ tab: "tab-1" });
  await page.press("Add account for Network");
  assert.match(dialogText(), /A sign-in is already open\./u);
  assert.deepEqual(dialogButtons(), ["Close", "Cancel"]);
  await pressInDialog("Cancel");
  assert.deepEqual(started, []);
  assert.match(text(), /in the tab that opened/u);
});

test("Cancel ends a first sign-in with the account it was for, which has nothing to lose", async () => {
  const { cancelled, client, page, removed, text } = await opened({
    first: true,
    tab: "tab-1",
  });
  await page.press(CANCEL);
  // Only this very sign-in, which connect ends or leaves: never a plain removal.
  assert.deepEqual(cancelled, [
    { account: "main", service: site, sign_in: "sign-in-1" },
  ]);
  assert.deepEqual(removed, []);
  await act(async () => {
    await client.fire("connect::accounts::on-changed", {
      account: "main",
      at: "2026-01-01T00:00:00Z",
      message: "",
      service: site,
      status: "removed",
    });
  });
  await vi.waitFor(() => {
    assert.doesNotMatch(text(), /in the tab that opened/u);
  });
});

test("Cancel on a row whose account connected meanwhile leaves it, shown as Connected", async () => {
  const { page, removed, text, world } = await opened({
    first: true,
    tab: "tab-1",
  });
  // It connects at connect, and this page has not heard of it yet.
  world.open = false;
  world.status = "connected";
  await page.press(CANCEL);
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.match(text(), /Connected/u);
  });
  assert.deepEqual(removed, []);
  assert.doesNotMatch(text(), /in the tab that opened|Error|couldn't/u);
  assert.equal(page.container.querySelector("[role=alert]") === null, true);
});

test("an account that was here before its sign-in is never ended with it, though it never worked", async () => {
  const { cancelled, page, removed, text } = await opened({ tab: "tab-1" });
  assert.match(text(), /To give up, leave it: it ends by itself/u);
  assert.throws(() => page.button(CANCEL));
  assert.deepEqual([cancelled, removed], [[], []]);
});

test("an account with a session is never removed to end its new sign-in, and says it works", async () => {
  const { page, removed, text } = await opened({ tab: "tab-1", works: true });
  assert.match(text(), /Connected/u);
  assert.match(text(), /To give up, leave it: it ends by itself/u);
  assert.throws(() => page.button(CANCEL));
  assert.deepEqual(removed, []);
});
