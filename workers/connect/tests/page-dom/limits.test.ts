// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import {
  accountChanged,
  limitsChanged,
  listLimits,
} from "../../src/contracts.ts";
import { AccountLimits } from "../../ui/src/limits.tsx";
import { signInsOf } from "../../ui/src/suites.ts";
import { keyAccount, service } from "../service-answers.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test("one cached read for two accounts, with a private update only on the affected row", async () => {
  const plans = "https://example.org/pricing";
  const [suite] = signInsOf(
    [
      {
        ...service("search", "Search", "key"),
        connecting: { plans_url: plans },
      },
    ],
    [
      keyAccount("search", "first"),
      { ...keyAccount("search", "second"), default: false },
    ]
  );
  assert.ok(suite);
  const row = suite.accounts.find((item) => item.account === "first");
  const other = suite.accounts.find((item) => item.account === "second");
  assert.ok(row && other);
  const entry = { service: "search", suite: "search", account: "first" };
  const now = Date.now();
  const rest = { low_percent: 10, services: [] };
  let answer: typeof listLimits.output.Type = { ...rest, accounts: [] };
  const held = Promise.withResolvers<typeof answer>();
  let hold = false;
  let fail = false;
  const client = fakeConsole(async (id, input) => {
    assert.equal(id, listLimits.id);
    assert.deepEqual(input, {});
    if (fail) {
      throw new Error("unavailable");
    }
    return hold ? await held.promise : answer;
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  await act(async () => {
    root.render(
      createElement(ConsolePage, {
        host: client,
        children: createElement(
          Fragment,
          null,
          createElement(
            "div",
            null,
            createElement(AccountLimits, { suite, row })
          ),
          createElement(
            "div",
            null,
            createElement(AccountLimits, { suite, row: other })
          )
        ),
      })
    );
    await Promise.resolve();
  });
  const [first, second] = container.children;
  assert.ok(first && second);
  assert.equal(first.textContent, "");
  assert.equal(second.textContent, "");
  assert.equal(client.calls.length, 1);
  assert.deepEqual(
    client.observers.map(({ source }) => source).toSorted(),
    [limitsChanged.id, accountChanged.id].toSorted()
  );
  answer = {
    ...rest,
    accounts: [
      { ...entry, readings: [], refused_at: now, retry_at: now + 60_000 },
    ],
  };
  await act(async () => {
    await client.fire(limitsChanged.id, {});
  });
  await vi.waitFor(() => {
    assert.match(
      first.textContent ?? "",
      /Too many requests.*Try again after/u
    );
  });
  assert.equal(second.textContent, "");
  answer = {
    ...rest,
    accounts: [
      {
        ...entry,
        readings: [
          {
            included: 3000,
            name: "credits",
            observed_at: now,
            remaining: 420,
            unit: "credits",
          },
        ],
      },
    ],
  };
  // A second change within a second is read when that second is over.
  const changed = async (calls: number) => {
    await act(async () => {
      await client.fire(limitsChanged.id, {});
    });
    await vi.waitFor(
      () => {
        assert.equal(client.calls.length, calls);
      },
      { timeout: 5000 }
    );
    await act(async () => {
      await Promise.resolve();
    });
  };
  fail = true;
  await changed(3);
  assert.match(first.textContent ?? "", /Too many requests/u);
  assert.match(second.textContent ?? "", /^$/u);
  fail = false;
  hold = true;
  await changed(4);
  assert.match(first.textContent ?? "", /Too many requests/u);
  await act(async () => {
    held.resolve(answer);
    await held.promise;
  });
  assert.match(first.textContent ?? "", /420 of .* credits left/u);
  assert.equal(first.querySelector("a")?.href, plans);
  assert.equal(second.textContent, "");
  assert.deepEqual(
    client.calls.map(({ functionId }) => functionId),
    Array.from({ length: 4 }, () => listLimits.id)
  );
});

const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/** One account of a service on a page opened at `opened`, by a clock the test moves. */
const openedPage = async (opened: number) => {
  const [suite] = signInsOf(
    [service("search", "Search", "key")],
    [keyAccount("search", "main")]
  );
  const row = suite?.accounts[0];
  assert.ok(suite && row);
  const rest = { low_percent: 10, services: [] };
  let answer: typeof listLimits.output.Type = { ...rest, accounts: [] };
  const client = fakeConsole(async () => await Promise.resolve(answer));
  const container = document.createElement("div");
  const root = createRoot(container);
  vi.useFakeTimers({ now: opened, toFake: ["Date", "setTimeout"] });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    vi.useRealTimers();
  });
  await act(async () => {
    root.render(
      createElement(ConsolePage, {
        children: createElement(AccountLimits, { row, suite }),
        host: client,
      })
    );
    await vi.advanceTimersByTimeAsync(0);
  });
  /** Connect says that much is left until then, and the page hears of it. */
  const says = async (remaining: number, observed: number, resets: number) => {
    answer = {
      ...rest,
      accounts: [
        {
          account: "main",
          readings: [
            {
              limit: 100,
              name: "requests",
              observed_at: observed,
              remaining,
              resets_at: resets,
              unit: "requests",
            },
          ],
          service: "search",
          suite: "search",
        },
      ],
    };
    await act(async () => {
      await client.fire(limitsChanged.id, {});
      await vi.advanceTimersByTimeAsync(5000);
    });
  };
  return { says, text: () => container.textContent ?? "" };
};

const OPENED = Date.UTC(2026, 11, 1, 12);
const MINUTE = 60_000;

test("a figure that came long after the page opened goes when its limit renews", async () => {
  const { says, text } = await openedPage(OPENED);
  const later = OPENED + 2 * 86_400_000;
  vi.setSystemTime(later);
  await says(5, later, later + MINUTE);
  // Today's times carry no day, though the page was opened two days before.
  assert.match(text(), /5 of 100 requests left/u);
  assert.doesNotMatch(text(), /Dec/u);
  await pass(MINUTE);
  assert.equal(text(), "");
});

test("a timer that rings a moment early by the clock is one ring, and the next figure shows", async () => {
  const { says, text } = await openedPage(OPENED);
  await says(5, OPENED, OPENED + MINUTE);
  assert.match(text(), /5 of 100 requests left/u);
  // The clock is set back a little while the timer runs.
  vi.setSystemTime(Date.now() - 1);
  await pass(MINUTE - 5000);
  assert.equal(text(), "");
  assert.ok(Date.now() < OPENED + MINUTE);
  await pass(100);
  const now = Date.now();
  await says(77, now, now + 60 * MINUTE);
  assert.match(text(), /77 of 100 requests left/u);
  // Today's times carry no day: the page's clock did not run ahead.
  assert.doesNotMatch(text(), /Dec/u);
});

test("what each service of a sign-in says, a silent one and one with little left included", async () => {
  const members = ["Mail", "Files", "Plain", "Unheard"].map((name) => ({
    ...service(name.toLowerCase(), name, "key"),
    suite: "office",
    suite_name: "Office",
  }));
  const [suite] = signInsOf(members, [
    {
      ...keyAccount("office", "main"),
      services: members.map(({ id }) => id),
    },
  ]);
  const row = suite?.accounts[0];
  assert.ok(suite && row);
  let answer: typeof listLimits.output.Type = {
    daily: {
      configuration_id: "work/agent-guard",
      observed_at: Date.now(),
      resets_at: Date.now() + 60_000,
      counts: [
        { functions: "*", services: ["mail", "files"], limit: 50, used: 37 },
        { functions: "files::*", services: ["files"], limit: 5, used: null },
      ],
    },
    accounts: [
      {
        account: "main",
        readings: [
          {
            limit: 100,
            name: "requests",
            observed_at: Date.now(),
            remaining: 5,
            unit: "requests",
          },
        ],
        service: "mail",
        suite: "office",
      },
    ],
    low_percent: 10,
    services: [
      { published: null, service: "plain" },
      { published: "allows 60 requests a minute", service: "files" },
    ],
  };
  const client = fakeConsole(async () => await Promise.resolve(answer));
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  await act(async () => {
    root.render(
      createElement(ConsolePage, {
        children: createElement(AccountLimits, { row, suite }),
        host: client,
      })
    );
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.match(container.textContent ?? "", /Mail · 5 of 100 requests left/u);
  });
  assert.match(
    container.textContent ?? "",
    /Files allows 60 requests a minute\. It never says how much is left\./u
  );
  assert.match(container.textContent ?? "", /Plain publishes no limit\./u);
  assert.doesNotMatch(container.textContent ?? "", /Unheard/u);
  assert.equal(
    container.textContent?.match(/37 of 50 daily calls used/gu)?.length,
    1
  );
  assert.match(container.textContent ?? "", /Shared across accounts/u);
  assert.match(container.textContent ?? "", /Usage unavailable/u);
  assert.equal(
    container.querySelector(
      'a[href="#/configuration/workers/work%2Fagent-guard/rateLimits"]'
    )?.textContent,
    "Change limits"
  );
  answer = { ...answer, daily: null };
  await act(async () => {
    await client.fire(limitsChanged.id, {});
  });
  await vi.waitFor(() => {
    assert.match(
      container.textContent ?? "",
      /Couldn’t check your agents’ daily limits/u
    );
    assert.match(container.textContent ?? "", /Mail · 5 of 100 requests left/u);
    assert.doesNotMatch(container.textContent ?? "", /37 of 50|Change limits/u);
  });
});
