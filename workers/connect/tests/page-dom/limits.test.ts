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
  let answer: typeof listLimits.output.Type = { accounts: [] };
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
    accounts: [
      {
        ...entry,
        readings: [
          { unit: "credits", remaining: 420, included: 3000, observed_at: now },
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
