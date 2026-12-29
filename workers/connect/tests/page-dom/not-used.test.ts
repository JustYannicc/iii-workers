// @vitest-environment happy-dom
// An account its service takes while iii's own part for it doesn't use it, on the whole page: an
// error with one sentence and a button that asks again, counted as needing attention.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { checksFinished } from "../../src/contracts.ts";
import { statusFrom } from "../../ui/src/one-flow/account-status.ts";
import { accountsFrom } from "../../ui/src/one-flow/from-rows.ts";
import { suitesOf } from "../../ui/src/suites.ts";
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { answers, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { lineOf } from "./flow-dom.ts";

const SLACK: ServiceEntry = {
  ...service("slack", "Slack", "sign_in"),
  declared: { kind: "key", owner: "running", readers: "owner" },
};
const SAID =
  "Slack accepts this sign-in, but iii's Slack doesn't use it. Signing in again won't change that: whoever runs this server needs to correct its setup.";

const NOT_USED = { not_used_by: "slack", not_used_service: "slack" };

const accountOf = (name: string, change: Partial<Account> = {}): Account => ({
  account: name,
  connected_at: "2026-01-01T00:00:00Z",
  default: name === "main",
  display_name: name,
  identity: { id: `U-${name}`, name },
  labels: [],
  named: true,
  proof: "proved",
  proved_at: "2026-01-02T00:00:00Z",
  scopes: [],
  service: "slack",
  services: ["slack"],
  sign_in_url: "https://engine.example.com/connect/slack",
  status: "connected",
  title: name,
  ...change,
});

/** The page with these accounts, which a test changes as connect would. */
const mount = async (accounts: Account[], slack = SLACK) => {
  const reply = answers([]);
  const client = fakeConsole((id, payload) => {
    switch (id) {
      case "connect::services::list": {
        return { services: [slack] };
      }
      case "connect::accounts::list": {
        return { accounts };
      }
      case "connect::accounts::check": {
        return accountOf("main");
      }
      case "connect::mcp-accounts::list":
      case "connect::steps::list": {
        return { services: [] };
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client);
  const line = (name: string) => lineOf(page.container, name);
  const tabs = () =>
    [...page.container.querySelectorAll('[role="tab"]')].map(
      ({ textContent }) => textContent
    );
  return { ...page, line, tabs };
};

test("it is an error with why, counts as needing attention, and Check now reads whether that changed", async () => {
  const accounts = [accountOf("main", { ...NOT_USED })];
  const { button, calls, container, line, press, said, tabs } =
    await mount(accounts);
  const text = () => line("main").textContent;
  assert.match(text(), /Error/u);
  assert.ok(text().includes(SAID), text());
  assert.doesNotMatch(text(), /Connected|Needs sign-in/u);
  assert.match(container.textContent, /1 of 2 connected, 1 needs attention\./u);
  // The other row is iii's own 1Password, which works.
  assert.deepEqual(tabs(), [
    "All",
    "Needs attention1",
    "Connected1",
    "Available",
  ]);
  // One thing to press: signing in again is in the menu, and helps nothing here.
  assert.deepEqual(
    [...line("main").querySelectorAll("button")].map((each) =>
      each.getAttribute("aria-label")
    ),
    ["Check now: main", "More for main"]
  );
  await act(async () => {
    button("More for main").click();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.match(document.body.textContent, /Sign in again/u);
  });
  // Still not used: it says no more than that it was checked.
  await press("Check now: main");
  await vi.waitFor(() => {
    assert.match([...said.values()].join(" "), /was checked/u);
  });
  assert.doesNotMatch([...said.values()].join(" "), /works/u);
  assert.match(text(), /Error/u);
  accounts[0] = accountOf("main");
  await press("Check now: main");
  await vi.waitFor(() => {
    assert.match(text(), /Connected/u);
  });
  assert.ok(!text().includes(SAID));
  assert.equal(
    calls.filter(({ functionId }) => functionId === "connect::accounts::check")
      .length,
    2
  );
  assert.match(container.textContent, /2 of 2 connected\./u);
});

test("asking again is the one thing its row offers and its sign-in counts as taken", () => {
  const [suite] = suitesOf([SLACK], [accountOf("main", { ...NOT_USED })]);
  const [row] = suite?.accounts ?? [];
  assert.ok(suite !== undefined && row !== undefined);
  assert.deepEqual(statusFrom(suite, row), {
    fix: { does: "check" },
    said: SAID,
    saved: true,
    state: "error",
  });
});

test("while connect finds out whether it is used it is Checking, in no other tab, and Check now does not say that it works", async () => {
  const accounts = [accountOf("main")];
  const { container, fire, line, press, said, tabs } = await mount(accounts);
  accounts[0] = accountOf("main", { use_checking: true });
  await press("Check now: main");
  await vi.waitFor(() => {
    assert.match([...said.values()].join(" "), /was checked/u);
  });
  assert.match(line("main").textContent, /Checking/u);
  assert.doesNotMatch(line("main").textContent, /Connected|Error|Check now/u);
  // iii's own 1Password is the one that is connected.
  assert.match(container.textContent, /1 of 2 connected\./u);
  assert.deepEqual(tabs(), [
    "All",
    "Needs attention",
    "Connected1",
    "Available",
  ]);
  // The worker's last answer lacked it: it stays Connected, and is not said to work.
  accounts[0] = accountOf("main", { use_missing: true });
  await act(async () => {
    await fire(checksFinished.id, {});
  });
  await vi.waitFor(() => {
    assert.match(line("main").textContent, /Connected/u);
  });
  await press("Check now: main");
  assert.doesNotMatch([...said.values()].join(" "), /works/u);
  accounts[0] = accountOf("main");
  await press("Check now: main");
  await vi.waitFor(() => {
    assert.match([...said.values()].join(" "), /Slack: main works\./u);
  });
});

test("a part of the server that isn't running is not blamed on its setup", async () => {
  const { container, line } = await mount(
    [accountOf("main", { ...NOT_USED })],
    {
      ...SLACK,
      declared: { kind: "key", owner: "not_running", readers: "owner" },
    }
  );
  assert.doesNotMatch(line("main").textContent, /Error|setup/u);
  assert.match(container.textContent, /isn't running right now/u);
  assert.doesNotMatch(container.textContent, /needs attention/u);
});

test("another service of the sign-in whose part isn't running hides nothing", () => {
  const stopped: ServiceEntry = {
    ...SLACK,
    declared: { kind: "key", owner: "not_running", readers: "owner" },
    id: "slack-files",
    name: "Slack files",
  };
  const account = accountOf("main", {
    ...NOT_USED,
    services: ["slack", "slack-files"],
  });
  const noticed = (used: string) =>
    suitesOf([SLACK, stopped], [{ ...account, not_used_service: used }])[0]
      ?.accounts[0]?.notUsedBy;
  assert.equal(noticed("slack"), "slack");
  assert.equal(noticed("slack-files"), undefined);
});

test("while its service can't be checked, it says only what was found before", async () => {
  const { line } = await mount([
    accountOf("main", { ...NOT_USED, proof: "unreachable" }),
  ]);
  const { textContent } = line("main");
  assert.match(textContent, /Error/u);
  assert.ok(
    textContent.includes(
      "iii's Slack didn't use this sign-in when it was last checked, and Slack couldn't be checked just now."
    ),
    textContent
  );
  assert.doesNotMatch(textContent, /accepts/u);
});

test("beside an account that is used, only its own line says so", async () => {
  const { container, line } = await mount([
    accountOf("main"),
    accountOf("work", { ...NOT_USED }),
  ]);
  assert.match(line("main").textContent, /Connected/u);
  assert.match(line("work").textContent, /Error/u);
  assert.match(container.textContent, /1 needs attention/u);
});

test("a sign-in that is over is said first", async () => {
  const { line } = await mount([
    accountOf("main", {
      ...NOT_USED,
      reason: "Slack refused the sign-in. Sign in again.",
      status: "needs_sign_in",
    }),
  ]);
  assert.match(line("main").textContent, /Needs sign-in/u);
  assert.ok(!line("main").textContent.includes(SAID));
});

const NOT_THERE =
  "iii couldn't hand this account on to Slack yet. It keeps trying.";

test("an account whose own copy isn't there yet is Checking first, then an error that needs attention, and Connected by itself once it is", async () => {
  const accounts = [accountOf("main", { use_checking: true })];
  const { calls, container, fire, line, press, said, tabs } =
    await mount(accounts);
  const text = () => line("main").textContent;
  assert.match(text(), /Checking/u);
  assert.doesNotMatch(text(), /Connected|Error/u);
  assert.match(container.textContent, /1 of 2 connected\./u);
  // The page leaves a second between two reads, so each change is waited for longer than that.
  accounts[0] = accountOf("main", { delivery_pending: true });
  await act(async () => {
    await fire(checksFinished.id, {});
  });
  await vi.waitFor(
    () => {
      assert.match(text(), /Error/u);
    },
    { timeout: 5000 }
  );
  assert.ok(text().includes(NOT_THERE), text());
  assert.doesNotMatch(text(), /Connected|Needs sign-in/u);
  assert.match(container.textContent, /1 of 2 connected, 1 needs attention\./u);
  assert.equal(tabs()[1], "Needs attention1");
  await press("Check now: main");
  await vi.waitFor(() => {
    assert.match([...said.values()].join(" "), /was checked/u);
  });
  assert.doesNotMatch([...said.values()].join(" "), /works/u);
  assert.ok(
    calls.some(({ functionId }) => functionId === "connect::accounts::check")
  );
  accounts[0] = accountOf("main");
  await act(async () => {
    await fire(checksFinished.id, {});
  });
  await vi.waitFor(
    () => {
      assert.match(text(), /Connected/u);
    },
    { timeout: 5000 }
  );
  assert.ok(!text().includes(NOT_THERE));
});

test("a suite of several services says it of an account's own copy too, and of the default's switch what it said", () => {
  const declared = { kind: "key", owner: "running", readers: "owner" } as const;
  const files = { ...SLACK, id: "slack-files", name: "Slack files" };
  const lineFor = (second: ServiceEntry, isDefault: boolean) => {
    const account = accountOf("main", {
      default: isDefault,
      delivery_pending: true,
      services: ["slack", "slack-files"],
    });
    const [suite] = suitesOf([SLACK, second], [account]);
    const [row] = suite?.accounts ?? [];
    assert.ok(suite !== undefined && row !== undefined);
    return accountsFrom(suite)[0]?.status.said ?? "";
  };
  const oneCopy = {
    ...files,
    declared: { ...declared, one_copy: true },
  } as const;
  assert.equal(lineFor(files, true), NOT_THERE);
  assert.equal(lineFor(oneCopy, false), NOT_THERE);
  assert.match(lineFor(oneCopy, true), /^Your default is saved/u);
});
