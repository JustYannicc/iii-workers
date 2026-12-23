// @vitest-environment happy-dom
// A sign-in beside the page, in iii's own browser: that browser may be signed in as another account,
// so the same sign-in can be had in a private tab.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { test, vi } from "vitest";

import { signInReadiness } from "../../src/contracts.ts";
import { answers, service, withReadiness } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import { dialogButtons, dialogNow, pressInDialog } from "./one-dialog.ts";

const PRIVATE = "Use a private tab for the Board sign-in";
const CANCEL = "Cancel the Board sign-in";

const draw = async (ready: boolean) => {
  const reply = answers([]);
  const starts: unknown[] = [];
  const client = fakeConsole(
    withReadiness((id, payload) => {
      switch (id) {
        case "connect::services::list": {
          return { services: [service("board", "Board", "sign_in")] };
        }
        case "connect::accounts::list": {
          return { accounts: [] };
        }
        case "connect::mcp-accounts::list": {
          return { services: [] };
        }
        case "connect::accounts::can-sign-in-here": {
          return { ready };
        }
        case "connect::accounts::sign-in-here": {
          starts.push(payload);
          return {
            account: "main",
            attempt: `try-${starts.length}`,
            expires_at: "2100-01-01T00:00:00Z",
            outcome: "opened",
            tab: `tab-${starts.length}`,
          };
        }
        case "connect::accounts::sign-in": {
          return {
            account: "main",
            attempt: "try-tab",
            service: "board",
            url: "https://engine.example.com/connect/start?service=board",
          };
        }
        case "connect::accounts::attempt": {
          return { service: "board", state: "waiting" };
        }
        default: {
          return reply(id, payload);
        }
      }
    })
  );
  const page = await mountConnections(client, { panels: true });
  searchList(page.container).find("Board");
  await vi.waitFor(() => {
    assert.ok(
      client.calls.some(({ functionId }) => functionId === signInReadiness.id)
    );
  });
  await page.press("Add account for Board");
  await pressInDialog("Sign in");
  return { page, starts };
};

test("a sign-in beside the page can be had in a private tab, once, in its own place", async () => {
  const { page, starts } = await draw(true);
  await vi.waitFor(() => {
    assert.equal(page.button(PRIVATE).disabled, false);
  });
  assert.equal(dialogNow(), undefined);
  assert.deepEqual(starts, [{ service: "board" }]);
  await page.press(PRIVATE);
  await vi.waitFor(() => {
    assert.deepEqual(page.opened, [
      { context: { sessionId: "tab-1" }, pageId: "browser" },
      { context: { sessionId: "tab-2" }, pageId: "browser" },
    ]);
  });
  // The same sign-in, for the same account.
  assert.deepEqual(starts, [
    { service: "board" },
    { private: true, service: "board" },
  ]);
  assert.throws(() => page.button(PRIVATE));
  assert.equal(page.button(CANCEL).disabled, false);
  await page.press(CANCEL);
  assert.throws(() => page.button(CANCEL));
});

test("a sign-in in a tab of the person's own offers no private one", async () => {
  const { page, starts } = await draw(false);
  await vi.waitFor(() => {
    assert.ok(dialogButtons().includes("Try again"));
  });
  assert.deepEqual(starts, []);
  assert.throws(() => page.button(PRIVATE));
});
