// @vitest-environment happy-dom
// An MCP server's sign-in on its Connections row: what the row waits for once the tab is open, and
// what it says when the tab came back, from connect's attempt and mcp-client's list.
import assert from "node:assert/strict";

import { constVoid } from "effect/Function";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { stepsWorkersChanged } from "../../src/contracts.ts";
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
  const second = Promise.withResolvers<{
    attempt: string;
    authorize_url: string;
  }>();
  /** Where the next removal stops. */
  const removal = new Map<"step", string>();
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
        // Only the first click's sign-in starts: a later one is left asking, or answered as told.
        return starts === 1
          ? { attempt: ATTEMPT, authorize_url: AUTHORIZE }
          : await second.promise;
      }
      case "connect::mcp-accounts::add": {
        throw typedFailure(id, {
          _tag: "McpAccountRefused",
          code: "label_taken",
        });
      }
      case "connect::mcp-accounts::remove": {
        if (!removal.has("step")) {
          return { removed: true };
        }
        throw typedFailure(id, {
          _tag: "McpAccountRefused",
          code: "removal_incomplete",
          step: removal.get("step"),
        });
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
  const page = await mountConnections(client, {
    confirms: true,
    context,
    panels: true,
  });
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
  /** The list changes on mcp-client's side: the page reads it again when a worker comes or goes. */
  const listed = async (state: McpAccountRow["state"]) => {
    accounts = [row(state), ...accounts.slice(1)];
    await act(async () => {
      await page.fire(stepsWorkersChanged.id, {});
    });
  };
  const start = async () => {
    await page.press(AGAIN);
    await vi.waitFor(() => {
      assert.match(text(), /Finish signing in to work in the new tab\./u);
    });
  };
  return { ...page, alert, end, listed, removal, second, start, text };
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
    await page.end(failed(key), "sign_in_again");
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

test("signing an account out ends the wait for its sign-in, and no other account's", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.press("Sign out of work-two");
  await vi.waitFor(() => {
    assert.match(page.text(), /Signed out of work-two\./u);
  });
  assert.match(page.text(), /Finish signing in to work in/u);
  await page.press("Sign out of work");
  await vi.waitFor(() => {
    assert.match(page.text(), /Signed out of work\./u);
  });
  assert.doesNotMatch(page.text(), /Finish signing in/u);
});

test("a refused Add leaves another account's sign-in waiting", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  const input = page.container.querySelector<HTMLInputElement>(
    "form input:not([type=search])"
  );
  assert.ok(input);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, "home");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await page.press("Add account");
  await vi.waitFor(() => {
    assert.match(page.alert() ?? "", /That name is taken/u);
  });
  assert.match(page.text(), /Finish signing in to work in/u);
});

test("not confirmed yet goes once the list shows the account connected", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.end(failed("sign-in.unconfirmed"), "connecting");
  await vi.waitFor(() => {
    assert.match(page.alert() ?? "", /isn't confirmed yet/u);
  });
  await page.listed("connected");
  await vi.waitFor(() => {
    assert.equal(page.alert(), undefined);
  });
  // It does not come back once that session ends.
  await page.listed("sign_in_again");
  await vi.waitFor(() => {
    assert.equal(page.button(AGAIN).disabled, false);
    assert.match(page.text(), /work\s*Sign in again/u);
  });
  assert.equal(page.alert(), undefined);
});

test("a second sign-in whose tab was closed before it opened ends the wait for the first", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.press(AGAIN);
  const tab = page.tabs.at(-1);
  assert.ok(tab !== undefined && page.tabs.length === 2);
  tab.closed = true;
  await act(async () => {
    page.second.resolve({ attempt: "another", authorize_url: AUTHORIZE });
    await page.second.promise;
  });
  await vi.waitFor(() => {
    assert.match(page.alert() ?? "", /closed before it opened/u);
  });
  assert.doesNotMatch(page.text(), /Finish signing in/u);
});

test("a second sign-in that did not start leaves the wait for the first", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.press(AGAIN);
  await act(async () => {
    page.second.reject(
      typedFailure("connect::mcp-accounts::sign-in-again", {
        _tag: "McpAccountRefused",
        code: "sign_in_unavailable",
      })
    );
    await page.second.promise.catch(constVoid);
  });
  await vi.waitFor(() => {
    assert.match(page.alert() ?? "", /couldn't be started/u);
  });
  assert.match(page.text(), /Finish signing in to work in/u);
});

for (const [step, waits] of [
  [undefined, false],
  ["remove", false],
  ["confirm", false],
  // Not signed out: the sign-in under way can still finish.
  ["sign_out", true],
] as const) {
  test(`a removal ${step === undefined ? "that went through" : `stopped at ${step}`} ${waits ? "leaves" : "ends"} the wait`, async () => {
    const page = await mounted("sign_in_again");
    await page.start();
    if (step !== undefined) {
      page.removal.set("step", step);
    }
    await page.press("Remove work");
    await vi.waitFor(() => {
      assert.match(
        page.text(),
        step === undefined ? /Removed work\./u : /Press Remove again/u
      );
    });
    assert.equal(/Finish signing in to work in/u.test(page.text()), waits);
  });
}
