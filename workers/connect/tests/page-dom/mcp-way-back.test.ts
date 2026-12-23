// @vitest-environment happy-dom
// An MCP server's sign-in on its Connections row: what the row waits for once the tab is open, and
// what it says when the tab came back, from connect's attempt and mcp-client's list.
import assert from "node:assert/strict";

import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import type { accountAttempt } from "../../src/contracts.ts";
import type { McpAccountRow } from "../../ui/src/mcp-accounts.ts";
import { answers, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

type Attempt = typeof accountAttempt.output.Type;

const AUTHORIZE = "https://mcp.example.com/authorize?server=cloudflare-work";
const ATTEMPT = "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11";
const WORK = "work at Cloudflare";
const AGAIN = `Sign in again to ${WORK}`;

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
      case "connect::mcp-accounts::add": {
        throw typedFailure(id, {
          _tag: "McpAccountRefused",
          code: "label_taken",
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
  const page = await mountConnections(client, { panels: true, context });
  await vi.waitFor(() => {
    page.button(`More for ${WORK}`);
  });
  const choose = async (account: string, name: string) => {
    await page.press(`More for ${account}`);
    const item = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((each) => each.textContent === name);
    assert.ok(item, name);
    await act(async () => {
      item.click();
      await Promise.resolve();
    });
  };
  /** Sign in again, from its button or, for a working account, from the menu. */
  const again = async () => {
    const shown = [...page.container.querySelectorAll("button")].some(
      (each) => each.getAttribute("aria-label") === AGAIN
    );
    await (shown ? page.press(AGAIN) : choose(WORK, "Sign in again"));
  };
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
  /** The list changes on mcp-client's side: the page reads it again when it is looked at. */
  const listed = async (state: McpAccountRow["state"]) => {
    accounts = [row(state), ...accounts.slice(1)];
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      await Promise.resolve();
    });
  };
  const start = async () => {
    await again();
    await vi.waitFor(() => {
      assert.match(text(), /Finish signing in to work in the new tab\./u);
    });
  };
  return { ...page, again, alert, choose, end, listed, start, text };
};

const failed = (key: string, account = "work"): Attempt => ({
  account,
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
    await page.again();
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
  await page.choose(WORK, "Sign out");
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
  await page.choose("work-two at Cloudflare", "Sign out");
  await vi.waitFor(() => {
    assert.match(page.text(), /Signed out of work-two\./u);
  });
  assert.match(page.text(), /Finish signing in to work in/u);
  await page.choose(WORK, "Sign out");
  await vi.waitFor(() => {
    assert.match(page.text(), /Signed out of work\./u);
  });
  assert.doesNotMatch(page.text(), /Finish signing in/u);
});

test("a refused Add leaves another account's sign-in waiting", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.press("Add another Cloudflare account");
  await vi.waitFor(() => {
    assert.match(page.alert() ?? "", /couldn't be added just now/u);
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
});

test("not confirmed yet stays while only other accounts of the service are connected", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.end(failed("sign-in.unconfirmed", "work"), "connecting");
  await vi.waitFor(() => {
    assert.match(page.alert() ?? "", /isn't confirmed yet/u);
  });
  // work-two is connected all along, and work is read again without having connected.
  await page.listed("sign_in_again");
  await vi.waitFor(() => {
    assert.match(page.text(), /workNeeds sign-in/u);
  });
  assert.match(page.alert() ?? "", /isn't confirmed yet/u);
});

/** The page over one account nobody named, whose sign-in ended while the list is still read. */
const answering = async () => {
  const reply = answers([]);
  const ended = Promise.withResolvers<Attempt>();
  const reread = Promise.withResolvers<null>();
  let over = false;
  let state: McpAccountRow["state"] | undefined;
  const client = fakeConsole(async (id, payload) => {
    if (id === "connect::services::list") {
      return { services: [service("cloudflare", "Cloudflare", "mcp_client")] };
    }
    if (id === "connect::accounts::attempt") {
      return await ended.promise;
    }
    if (id === "connect::mcp-accounts::add") {
      state = "sign_in_again";
      return { attempt: ATTEMPT, authorize_url: AUTHORIZE, label: "main" };
    }
    if (id === "connect::mcp-accounts::list") {
      if (over) {
        await reread.promise;
      }
      const main = {
        by: "connect",
        label: "main",
        server: "cloudflare-main",
        state,
      };
      return {
        services: [
          {
            accounts: state === undefined ? [] : [main],
            guard: "ready",
            guard_glob: "mcp::cloudflare-*::*",
            mcp_client: "ready",
            service: "cloudflare",
          },
        ],
      };
    }
    return reply(id, payload);
  });
  const page = await mountConnections(client, { panels: true });
  const text = () => page.container.textContent;
  await vi.waitFor(() => {
    assert.equal(page.button("Connect Cloudflare").disabled, false);
  });
  await page.press("Connect Cloudflare");
  await vi.waitFor(() => {
    assert.match(text(), /Finish signing in to Cloudflare in the new tab\./u);
    assert.match(
      text(),
      /CloudflareWaiting for you.*CloudflareWaiting for you/u
    );
  });
  return {
    ...page,
    /** The tab came back; the list is asked again and does not answer yet. */
    end: async (answer: Attempt) => {
      over = true;
      await act(async () => {
        ended.resolve(answer);
        await ended.promise;
      });
    },
    listed: async (next: McpAccountRow["state"]) => {
      state = next;
      await act(async () => {
        reread.resolve(null);
        await reread.promise;
      });
    },
    text,
  };
};

test("right after a sign-in the row says Checking… until the list has answered, then Connected", async () => {
  const page = await answering();
  await page.end({ account: "main", service: "cloudflare", state: "done" });
  await vi.waitFor(() => {
    assert.match(page.text(), /CloudflareChecking….*CloudflareChecking…/u);
  });
  // The list may miss an account until it has answered.
  assert.equal(page.button("Add another Cloudflare account").disabled, true);
  assert.doesNotMatch(page.text(), /Not connected|Needs sign-in/u);
  await page.listed("connected");
  await vi.waitFor(() => {
    assert.match(page.text(), /CloudflareConnected.*CloudflareConnected/u);
    assert.match(
      [...page.said.values()].join("\n"),
      /^Cloudflare is connected\.$/mu
    );
  });
  assert.doesNotMatch(page.text(), /Checking…|\bmain\b/u);
});

test("a sign-in that failed names the account as its row does, never by its label", async () => {
  const page = await answering();
  await page.end(failed("sign-in.declined", "main"));
  await page.listed("sign_in_again");
  await vi.waitFor(() => {
    assert.equal(
      page.container
        .querySelector('[role="alert"]')
        ?.textContent.startsWith("Access to Cloudflare was declined."),
      true
    );
    assert.match(page.text(), /CloudflareNeeds sign-in/u);
  });
});

/** The page whose add leaves main behind, with the list's next answer held back. */
const heldList = async (add: "fails" | "starts") => {
  const reply = answers([]);
  const reread = Promise.withResolvers<null>();
  let added = false;
  const client = fakeConsole(async (id, payload) => {
    if (id === "connect::services::list") {
      return { services: [service("cloudflare", "Cloudflare", "mcp_client")] };
    }
    if (id === "connect::accounts::attempt") {
      return await Promise.withResolvers<never>().promise;
    }
    if (id === "connect::mcp-accounts::add") {
      added = true;
      if (add === "fails") {
        throw typedFailure(id, {
          _tag: "McpAccountRefused",
          code: "sign_in_unavailable",
        });
      }
      return { attempt: ATTEMPT, authorize_url: AUTHORIZE, label: "main" };
    }
    if (id === "connect::mcp-accounts::list") {
      if (added) {
        await reread.promise;
      }
      return {
        services: [
          {
            accounts: added
              ? [
                  {
                    by: "connect",
                    label: "main",
                    server: "cloudflare-main",
                    state: "sign_in_again",
                  },
                ]
              : [],
            guard: "ready",
            guard_glob: "mcp::cloudflare-*::*",
            mcp_client: "ready",
            service: "cloudflare",
          },
        ],
      };
    }
    return reply(id, payload);
  });
  const page = await mountConnections(client, { panels: true });
  await vi.waitFor(() => {
    assert.equal(page.button("Connect Cloudflare").disabled, false);
  });
  return {
    ...page,
    adds: () =>
      page.calls.filter(
        ({ functionId }) => functionId === "connect::mcp-accounts::add"
      ).length,
    release: async () => {
      await act(async () => {
        reread.resolve(null);
        await reread.promise;
      });
    },
  };
};

test.each(["fails", "starts"] as const)(
  "after an add that %s, Connect stays off until the list shows what it left, so no second account is made",
  async (add) => {
    const page = await heldList(add);
    await page.press("Connect Cloudflare");
    await vi.waitFor(() => {
      assert.match(
        page.container.textContent,
        add === "fails" ? /couldn't be started/u : /Finish signing in to/u
      );
    });
    assert.equal(page.button("Connect Cloudflare").disabled, true);
    await page.press("Connect Cloudflare");
    assert.equal(page.adds(), 1);
    await page.release();
    await vi.waitFor(() => {
      page.button("Sign in again to Cloudflare");
      assert.equal(
        page.button("Add another Cloudflare account").disabled,
        false
      );
    });
  }
);
