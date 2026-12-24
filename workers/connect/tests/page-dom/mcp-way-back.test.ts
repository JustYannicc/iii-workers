// @vitest-environment happy-dom
// An MCP server's sign-in on the Connections page: what the dialog waits for once the tab is open,
// and what the page says when the tab came back, from connect's attempt and mcp-client's list.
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
import {
  buttonIn,
  choose as chooseIn,
  click,
  dialog,
  dialogIsOpen,
  findButton,
  lineOf,
  pressIn,
  send,
} from "./flow-dom.ts";

type Attempt = typeof accountAttempt.output.Type;

const AUTHORIZE = "https://mcp.example.com/authorize?server=cloudflare-work";
const ATTEMPT = "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11";
const WORK = "work";
const ADD = "Add account for Cloudflare";
const WAITING = /Sign in at Cloudflare in the tab that opened\./u;

/** What the page says went wrong, in the dialog or on the row. */
const alert = () => document.querySelector('[role="alert"]')?.textContent;

/** What connect says beside an account that connected: its server listed its tools then. */
const PROVED = {
  proof: "proved",
  proved_at: "2026-01-01T00:00:00.000Z",
} as const;

const row = (state: McpAccountRow["state"]): McpAccountRow => ({
  by: "connect",
  label: "work",
  server: "cloudflare-work",
  state,
  ...(state === "connected" && PROVED),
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
  /** What the next reads of the list still say of the first account, one each. */
  const stale: McpAccountRow["state"][] = [];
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
        const old = stale.shift();
        return {
          services: [
            {
              accounts:
                old === undefined ? accounts : [row(old), ...accounts.slice(1)],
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
    lineOf(page.container, WORK);
  });
  const choose = async (account: string, name: string) => {
    await chooseIn(page.container, account, name);
  };
  /** Sign in again, from the account's button or, for a working one, from the menu. */
  const again = async () => {
    const signsIn = findButton(
      lineOf(page.container, WORK),
      `Sign in again: ${WORK}`
    );
    await (signsIn === undefined
      ? choose(WORK, "Sign in again")
      : click(signsIn));
    await send();
  };
  const text = () => page.container.textContent;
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
    await again();
    await vi.waitFor(() => {
      assert.match(dialog().textContent, WAITING);
      // Connect has answered, and the tab is on its way.
      assert.equal(page.tabs.at(-1)?.sent.length, 1);
    });
  };
  /** The page's other tab draws the row anew: the dialog that was open is gone, its sign-in is not. */
  const reopen = async () => {
    const tab = [
      ...page.container.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((item) => item.textContent.startsWith("Needs attention"));
    assert.ok(tab);
    await click(tab);
  };
  return {
    ...page,
    again,
    choose,
    end,
    listed,
    removal,
    reopen,
    second,
    stale,
    start,
    text,
  };
};

const failed = (key: string, account = "work"): Attempt => ({
  account,
  reason: { key, text: "planted-words" },
  service: "cloudflare",
  state: "failed",
});

/** Agrees to an account's removal. */
const removeOf = async (
  page: Awaited<ReturnType<typeof mounted>>,
  account: string
) => {
  await page.choose(account, "Remove");
  await pressIn(dialog(), "Remove");
};

test("the dialog waits for the sign-in's tab, tells connect its console, and shows the account connected", async () => {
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
    assert.match(dialog().textContent, /Connected.*work/u);
    assert.match(
      [...page.said.values()].join("\n"),
      /Cloudflare: work is connected\./u
    );
  });
  assert.equal(alert(), undefined);
});

for (const [key, words] of [
  ["sign-in.declined", /^work · Access to Cloudflare was declined\./u],
  ["sign-in.not-completed", /^work · Cloudflare did not complete the sign-in/u],
  ["sign-in.unconfirmed", /^work · .*isn't confirmed yet/u],
] as const) {
  test(`${key} is said in the dialog, with the account it was for`, async () => {
    const page = await mounted("connected");
    await page.start();
    await page.end(failed(key), "sign_in_again");
    await vi.waitFor(() => {
      assert.match(alert() ?? "", words);
    });
    assert.doesNotMatch(document.body.textContent, WAITING);
    assert.doesNotMatch(document.body.textContent, /planted-words/u);
    // Closed, the row goes back to what the account is; the next sign-in starts afresh.
    await pressIn(dialog(), "Cancel");
    assert.equal(alert(), undefined);
    await page.again();
    assert.equal(alert(), undefined);
  });
}

test("a sign-in connect no longer knows is said neutrally", async () => {
  const page = await mounted("connected");
  await page.start();
  await page.end({ service: "", state: "gone" }, "connected");
  await vi.waitFor(() => {
    assert.match(alert() ?? "", /no longer open\. The list shows/u);
  });
});

test("a sign-in connect no longer knows is connected once the list shows it", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.end({ service: "", state: "gone" }, "connected");
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /Connected.*work/u);
  });
  assert.equal(alert(), undefined);
});

test("an account that connects while a sign-in connect no longer knows is looked up is shown connected", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  page.stale.push("sign_in_again");
  await page.end({ service: "", state: "gone" }, "connected");
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /Connected.*work/u);
    assert.match(lineOf(page.container, WORK).textContent, /Connected/u);
  });
  assert.equal(alert(), undefined);
});

test("Cancel puts the wait away, and the account goes back to what it is", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await pressIn(dialog(), "Cancel");
  assert.equal(dialogIsOpen(), false);
  assert.doesNotMatch(page.text(), WAITING);
  assert.match(lineOf(page.container, WORK).textContent, /Needs sign-in/u);
});

test("Try again goes on with the same account, never a second one", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await pressIn(dialog(), "Try again");
  assert.deepEqual(
    page.calls
      .filter(({ functionId }) => /mcp-accounts::(?!list)/u.test(functionId))
      .map(({ functionId }) => functionId),
    [
      "connect::mcp-accounts::sign-in-again",
      "connect::mcp-accounts::sign-in-again",
    ]
  );
  assert.equal(page.tabs.length, 2);
});

test("a console opened by the sign-in's tab says at the service how it ended", async () => {
  const page = await mounted("sign_in_again", {
    attempt: ATTEMPT,
    service: "cloudflare",
  });
  await page.end(failed("sign-in.declined"), "sign_in_again");
  await vi.waitFor(() => {
    assert.match(alert() ?? "", /^work · Access to Cloudflare was declined/u);
  });
  assert.equal(document.activeElement?.tagName, "LI");
});

test("removing an account ends the wait for its sign-in, and no other account's", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.reopen();
  await vi.waitFor(() => {
    assert.match(page.text(), WAITING);
  });
  await removeOf(page, "work-two");
  await vi.waitFor(() => {
    assert.match([...page.said.values()].join("\n"), /Removed work-two\./u);
  });
  assert.match(page.text(), WAITING);
  await removeOf(page, WORK);
  await vi.waitFor(() => {
    assert.match([...page.said.values()].join("\n"), /Removed work\./u);
  });
  assert.doesNotMatch(page.text(), WAITING);
});

test("a refused Add leaves another account's sign-in waiting", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.reopen();
  await vi.waitFor(() => {
    assert.match(page.text(), WAITING);
  });
  await page.press(ADD);
  await send();
  await vi.waitFor(() => {
    assert.match(alert() ?? "", /couldn't be added just now/u);
  });
  await pressIn(dialog(), "Cancel");
  assert.match(page.text(), WAITING);
});

test("not confirmed yet goes once the list shows the account connected", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.end(failed("sign-in.unconfirmed"), "connecting");
  await vi.waitFor(() => {
    assert.match(alert() ?? "", /isn't confirmed yet/u);
  });
  // A second change of the list within a second may be read when that second is over.
  await page.listed("connected");
  await vi.waitFor(
    () => {
      assert.equal(alert(), undefined);
    },
    { timeout: 5000 }
  );
  await pressIn(dialog(), "Done");
  // It does not come back once that session ends.
  await page.listed("sign_in_again");
  await vi.waitFor(
    () => {
      assert.match(lineOf(page.container, WORK).textContent, /Needs sign-in/u);
    },
    { timeout: 5000 }
  );
  assert.equal(page.button(`Sign in again: ${WORK}`).disabled, false);
  assert.equal(alert(), undefined);
});

test("not confirmed yet stays while only other accounts of the service are connected", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await page.end(failed("sign-in.unconfirmed", "work"), "connecting");
  await vi.waitFor(() => {
    assert.match(alert() ?? "", /isn't confirmed yet/u);
  });
  // work-two is connected all along, and work is read again without having connected.
  await page.listed("sign_in_again");
  await vi.waitFor(() => {
    assert.match(lineOf(page.container, WORK).textContent, /Needs sign-in/u);
  });
  assert.match(alert() ?? "", /isn't confirmed yet/u);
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
        ...(state === "connected" && PROVED),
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
    assert.equal(page.button(ADD).disabled, false);
  });
  await page.press(ADD);
  await send();
  await vi.waitFor(() => {
    assert.match(dialog().textContent, WAITING);
    // An open sign-in waits for the person.
    assert.match(text(), /CloudflareNeeds sign-in/u);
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

test("right after a sign-in the page says Checking until the list has answered, then Connected", async () => {
  const page = await answering();
  await page.end({ account: "main", service: "cloudflare", state: "done" });
  await vi.waitFor(() => {
    assert.match(page.text(), /CloudflareChecking/u);
  });
  // The list may miss an account until it has answered.
  assert.equal(page.button(ADD).disabled, true);
  assert.match(dialog().textContent, /Checking that it works/u);
  assert.doesNotMatch(page.text(), /CloudflareConnected|Needs sign-in/u);
  await page.listed("connected");
  await vi.waitFor(() => {
    assert.match(page.text(), /CloudflareConnected/u);
    assert.match(
      [...page.said.values()].join("\n"),
      /^Cloudflare is connected\.$/mu
    );
  });
  assert.match(dialog().textContent, /Connected.*Cloudflare/u);
  assert.doesNotMatch(document.body.textContent, /Checking|\bmain\b/u);
});

test("a sign-in that failed names the account as its row does, never by its label", async () => {
  const page = await answering();
  await page.end(failed("sign-in.declined", "main"));
  await page.listed("sign_in_again");
  await vi.waitFor(() => {
    assert.equal(
      alert()?.startsWith("Access to Cloudflare was declined."),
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
    assert.equal(page.button(ADD).disabled, false);
  });
  return {
    ...page,
    adds: () =>
      page.calls.filter(
        ({ functionId }) => functionId === "connect::mcp-accounts::add"
      ).length,
    /** The sign-ins of an account already there, by what each asked. */
    again: () =>
      page.calls.flatMap(({ functionId, payload }) =>
        functionId === "connect::mcp-accounts::sign-in-again" ? [payload] : []
      ),
    release: async () => {
      await act(async () => {
        reread.resolve(null);
        await reread.promise;
      });
    },
  };
};

test.each(["fails", "starts"] as const)(
  "after an add that %s, no other starts until the list shows what it left, and the next press goes on with that one",
  async (add) => {
    const page = await heldList(add);
    await page.press(ADD);
    await send();
    await vi.waitFor(() => {
      if (add === "fails") {
        assert.match(alert() ?? "", /couldn't be started/u);
      } else {
        assert.match(dialog().textContent, WAITING);
      }
    });
    assert.equal(page.button(ADD).disabled, true);
    if (add === "fails") {
      assert.equal(buttonIn(dialog(), "Sign in").disabled, true);
      await send();
    } else {
      assert.equal(findButton(dialog(), "Try again") === undefined, true);
    }
    assert.equal(page.adds(), 1);
    await page.release();
    await vi.waitFor(() => {
      lineOf(page.container, "Cloudflare");
      assert.equal(page.button(ADD).disabled, false);
    });
    // Its account is on the list now: signing in again is for that one.
    await (add === "fails" ? send() : pressIn(dialog(), "Try again"));
    assert.equal(page.adds(), 1);
    assert.deepEqual(page.again(), [
      {
        console: "https://console.example.com/",
        label: "main",
        service: "cloudflare",
      },
    ]);
  }
);

test("a second sign-in whose tab was closed before it opened ends the wait for the first", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await pressIn(dialog(), "Try again");
  const tab = page.tabs.at(-1);
  assert.ok(tab !== undefined && page.tabs.length === 2);
  tab.closed = true;
  await act(async () => {
    page.second.resolve({ attempt: "another", authorize_url: AUTHORIZE });
    await page.second.promise;
  });
  await vi.waitFor(() => {
    assert.match(alert() ?? "", /closed before it opened/u);
  });
  assert.doesNotMatch(document.body.textContent, WAITING);
});

test("a second sign-in that did not start leaves the wait for the first", async () => {
  const page = await mounted("sign_in_again");
  await page.start();
  await pressIn(dialog(), "Try again");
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
    assert.match(alert() ?? "", /couldn't be started/u);
  });
  assert.match(dialog().textContent, WAITING);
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
    await page.reopen();
    await vi.waitFor(() => {
      assert.match(page.text(), WAITING);
    });
    if (step !== undefined) {
      page.removal.set("step", step);
    }
    await removeOf(page, WORK);
    await vi.waitFor(() => {
      assert.match(
        step === undefined
          ? [...page.said.values()].join("\n")
          : (alert() ?? ""),
        step === undefined ? /Removed work\./u : /Remove it again/u
      );
    });
    assert.equal(WAITING.test(page.text()), waits);
  });
}
