// @vitest-environment happy-dom
// An MCP server's sign-in on its Connections row: what the row waits for once the tab is open, and
// what it says when the tab came back, from connect's attempt and mcp-client's list.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import type { accountAttempt } from "../../src/contracts.ts";
import type { McpAccountRow } from "../../ui/src/mcp-accounts.ts";
import { answers, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

type Attempt = typeof accountAttempt.output.Type;

const AUTHORIZE = "https://mcp.example.com/authorize?server=cloudflare-work";
const ATTEMPT = "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11";
const AGAIN = "Sign in again to work";

const row = (state: McpAccountRow["state"]): McpAccountRow => ({
  by: "connect",
  label: "work",
  server: "cloudflare-work",
  state,
});

const mounted = async (
  before: McpAccountRow["state"],
  context?: Readonly<Record<string, string>>
) => {
  const reply = answers([]);
  let starts = 0;
  const ended = Promise.withResolvers<Attempt>();
  let accounts = [
    row(before),
    // Another account whose name begins alike, connected all along.
    { ...row("connected"), label: "work-two", server: "cloudflare-work-two" },
  ];
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case "connect::services::list": {
        return {
          services: [service("cloudflare", "Cloudflare", "mcp_client")],
        };
      }
      case "connect::accounts::list": {
        return { accounts: [] };
      }
      case "connect::mcp-accounts::list": {
        return {
          services: [
            {
              accounts,
              guard: "ready",
              guard_glob: "mcp::cloudflare-*::*",
              mcp_client: "ready",
              service: "cloudflare",
            },
          ],
        };
      }
      case "connect::mcp-accounts::sign-in-again": {
        starts += 1;
        // Only the first click's sign-in starts: a later one is left asking.
        return starts === 1
          ? { attempt: ATTEMPT, authorize_url: AUTHORIZE }
          : await Promise.withResolvers<never>().promise;
      }
      case "connect::mcp-accounts::sign-out": {
        return { state: "sign_in_again" };
      }
      case "connect::accounts::attempt": {
        return await ended.promise;
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client, { panels: true, context });
  await vi.waitFor(() => {
    page.button(AGAIN);
  });
  const text = () => page.container.textContent;
  const alert = () =>
    page.container.querySelector('[role="alert"]')?.textContent;
  const end = async (answer: Attempt, after: McpAccountRow["state"]) => {
    accounts = [row(after), ...accounts.slice(1)];
    await act(async () => {
      ended.resolve(answer);
      await ended.promise;
    });
  };
  const start = async () => {
    await page.press(AGAIN);
    await vi.waitFor(() => {
      assert.match(text(), /Finish signing in to work in the new tab\./u);
    });
  };
  return { ...page, alert, end, start, text };
};

const failed = (key: string): Attempt => ({
  account: "work",
  reason: { key, text: "planted-words" },
  service: "cloudflare",
  state: "failed",
});

test("the row waits for the sign-in's tab, tells connect its console, and shows the account connected", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  assert.deepEqual(page.tabs[0]?.sent, [AUTHORIZE]);
  assert.deepEqual(
    page.calls.find(
      ({ functionId }) => functionId === "connect::mcp-accounts::sign-in-again"
    )?.payload,
    {
      console: "https://console.example.com/",
      label: "work",
      service: "cloudflare",
    }
  );
  await page.end(
    { account: "work", service: "cloudflare", state: "done" },
    "connected"
  );
  await vi.waitFor(() => {
    assert.doesNotMatch(page.text(), /Finish signing in|Sign in again$/u);
    assert.match(
      [...page.said.values()].join("\n"),
      /Cloudflare: work is connected\./u
    );
  });
  assert.equal(page.alert(), undefined);
});

for (const [key, words] of [
  ["sign-in.declined", /^work · Access to Cloudflare was declined\./u],
  ["sign-in.not-completed", /^work · Cloudflare did not complete the sign-in/u],
  ["sign-in.unconfirmed", /^work · .*isn't confirmed yet/u],
] as const) {
  test(`${key} is said on the row, with the account it was for`, async () => {
    const page = await mounted("connected");
    await page.start();
    await page.end(failed(key), "connected");
    await vi.waitFor(() => {
      assert.match(page.alert() ?? "", words);
    });
    assert.doesNotMatch(page.text(), /Finish signing in|planted-words/u);
    // The next click starts afresh.
    await page.press(AGAIN);
    assert.equal(page.alert(), undefined);
  });
}

test("a sign-in connect no longer knows is said neutrally, unless the list shows that it connected", async () => {
  const over = await mounted("connected");
  await over.start();
  await over.end({ service: "", state: "gone" }, "connected");
  await vi.waitFor(() => {
    assert.match(over.alert() ?? "", /no longer open\. The list shows/u);
  });
  const signedIn = await mounted("sign_in_again");
  await signedIn.start();
  await signedIn.end({ service: "", state: "gone" }, "connected");
  await vi.waitFor(() => {
    assert.doesNotMatch(signedIn.text(), /Finish signing in/u);
  });
  assert.equal(signedIn.alert(), undefined);
});

test("what a sign-in said goes with the next click on the row, Sign out too", async () => {
  const page = await mounted("connected");
  await page.start();
  await page.end(failed("sign-in.declined"), "connected");
  await vi.waitFor(() => {
    assert.match(page.alert() ?? "", /declined/u);
  });
  await page.press("Sign out of work");
  await vi.waitFor(() => {
    assert.match(page.text(), /Signed out of work\./u);
  });
  assert.equal(page.alert(), undefined);
});

test("Stop waiting puts it away", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.press("Stop waiting for the Cloudflare sign-in");
  assert.doesNotMatch(page.text(), /Finish signing in/u);
});

test("a console opened by the sign-in's tab says at the service how it ended", async () => {
  const page = await mounted("sign_in_again", {
    attempt: ATTEMPT,
    service: "cloudflare",
  });
  await page.end(failed("sign-in.declined"), "sign_in_again");
  await vi.waitFor(() => {
    assert.match(
      page.alert() ?? "",
      /^work · Access to Cloudflare was declined/u
    );
  });
  assert.equal(document.activeElement?.tagName, "LI");
});
