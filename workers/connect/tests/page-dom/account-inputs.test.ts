// @vitest-environment happy-dom
// A connected account asks for nothing it does not need: the whole Connections page, drawn over an
// in-memory console, with an account whose services may ask for a file or a password.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { mountConnections } from "./connections-page.ts";

const BASE = "https://engine.example.com:3111";

const certificate = {
  kind: "file",
  label: "Your certificate",
  name: "certificate",
  once: true,
  purpose: "Only for signed mail.",
} as const;
const password = {
  kind: "text",
  label: "Its password",
  name: "password",
} as const;

const mail = (
  inputs: NonNullable<ServiceEntry["inputs"]> = [certificate, password]
): ServiceEntry => ({
  accounts: ["main"],
  id: "notes",
  inputs,
  name: "Notes",
  sign_in_url: `${BASE}/connect/start?service=notes`,
  suite: "notes",
  suite_name: "Notes",
  takes: "key",
});

const ada: Account = {
  account: "main",
  connected_at: "2026-02-20T09:00:00Z",
  default: true,
  identity: { id: "u1", name: "ada@example.com" },
  labels: [],
  scopes: [],
  service: "notes",
  services: ["notes"],
  sign_in_url: `${BASE}/connect/start?service=notes&account=main`,
  proof: "proved",
  status: "connected",
};

/** The page over one service and one account, which a test may change between reads. */
const page = async (service: ServiceEntry, first: Account) => {
  const lists = { account: first };
  const client = fakeConsole((id) => {
    switch (id) {
      case "connect::services::list": {
        return { services: [service] };
      }
      case "connect::accounts::list": {
        return { accounts: [lists.account] };
      }
      case "connect::clients::list": {
        return { clients: [] };
      }
      case "connect::steps::list": {
        return { services: [] };
      }
      case "connect::connections::list": {
        return { workers: [] };
      }
      case "connect::inputs::set":
      case "connect::inputs::remove": {
        return { account: "main", input: "certificate", service: "notes" };
      }
      default: {
        return {};
      }
    }
  });
  const drawn = await mountConnections(client);
  const text = () => drawn.container.textContent ?? "";
  const menu = async () => {
    const trigger = drawn.button("More for ada@example.com");
    await act(async () => {
      trigger.click();
      await Promise.resolve();
    });
    return [...document.querySelectorAll('[role="menuitem"]')];
  };
  const choose = async (label: string) => {
    const items = await menu();
    const item = items.find((each) => each.textContent === label);
    assert.ok(item instanceof HTMLElement, label);
    await act(async () => {
      item.click();
      await Promise.resolve();
    });
  };
  const change = async (account: Account) => {
    lists.account = account;
    const before = client.calls.length;
    await act(async () => {
      await client.fire("connect::inputs::on-changed", {
        account: "main",
        input: "certificate",
        service: "notes",
        status: "asked",
      });
      await vi.waitFor(() => {
        assert.ok(
          client.calls
            .slice(before)
            .some(({ functionId }) => functionId === "connect::accounts::list")
        );
      });
    });
  };
  return { ...drawn, change, choose, menu, text };
};

const dialog = () => document.querySelector('[role="dialog"]');

test("a connected account shows no input and no warning, on its row or in its menu", async () => {
  const { choose, container, text } = await page(mail(), ada);
  assert.match(text(), /ada@example\.comConnected/u);
  assert.doesNotMatch(text(), /certificate|Its password|Not given/u);
  assert.equal(container.querySelectorAll("form").length, 0);
  await choose("What it may do");
  assert.doesNotMatch(
    dialog()?.textContent ?? "",
    /certificate|password|INPUT__|secret:\/\//u
  );
});

test("an open page asks once a request was refused, saying what was tried; Not now puts only that away", async () => {
  const { calls, change, press, text } = await page(mail(), ada);
  await change({
    ...ada,
    inputs_asked: [{ doing: "add a certificate", input: "notes:certificate" }],
  });
  const why =
    /Something tried to add a certificate and was stopped\. It needs this from you\./u;
  assert.match(text(), /ada@example\.comError/u);
  assert.match(text(), why);
  await press("Give it: ada@example.com");
  const said = dialog()?.textContent ?? "";
  assert.match(said, why);
  assert.match(said, /Your certificate/u);
  assert.doesNotMatch(said, /Its password/u);
  const later = document.querySelector<HTMLElement>(
    '[aria-label="Not now: stop asking ada@example.com for this"]'
  );
  assert.ok(later);
  await act(async () => {
    later.click();
    await Promise.resolve();
  });
  assert.deepEqual(
    calls
      .filter(({ functionId }) => functionId === "connect::inputs::remove")
      .map(({ payload }) => payload),
    [
      {
        account: "main",
        asked_only: true,
        input: "certificate",
        service: "notes",
      },
    ]
  );
});

/** The account asked for its password by a request that does `doing`. */
const wanted = (doing: string): Account => ({
  ...ada,
  inputs_asked: [{ doing, input: "notes:password" }],
});

test("what is typed stays when another refused request changes why it is asked", async () => {
  const { change, press } = await page(mail(), wanted("add a user"));
  await press("Give it: ada@example.com");
  const field = () => dialog()?.querySelector("input[type=password]");
  const before = field();
  assert.ok(before instanceof HTMLInputElement);
  before.value = "half-typed";
  await change(wanted("change a user"));
  assert.match(
    dialog()?.textContent ?? "",
    /Something tried to change a user/u
  );
  // Compared as a boolean: a failed comparison of two nodes prints the whole page.
  assert.ok(field() === before, "the same field is there");
  assert.equal(before.value, "half-typed");
});

test("a dialog the menu opened stays when the account starts needing its key", async () => {
  const { change, choose } = await page(mail(), ada);
  await choose("What it may do");
  const open = dialog();
  assert.ok(open);
  await change({ ...ada, status: "needs_sign_in" });
  assert.ok(dialog() === open, "the same dialog is open");
});

test("an input the service cannot work without is asked for at once, until it is given", async () => {
  const needed = mail([{ ...password, needed: "always" }]);
  const { change, press, text } = await page(needed, ada);
  assert.match(text(), /Notes can't work without this\./u);
  assert.match(text(), /ada@example\.comError/u);
  await press("Give it: ada@example.com");
  assert.doesNotMatch(dialog()?.textContent ?? "", /Not now/u);
  await change({ ...ada, inputs: ["notes:password"] });
  assert.equal(dialog(), null);
  assert.doesNotMatch(text(), /can't work without this/u);
});

test("a key is replaced through Sign in again, on its own account", async () => {
  const { calls, choose } = await page(mail(), ada);
  await choose("Sign in again");
  const open = dialog();
  assert.match(open?.textContent ?? "", /ada@example\.com/u);
  const field = open?.querySelector("input[type=password]");
  assert.ok(field instanceof HTMLInputElement);
  field.value = "new-key";
  await act(async () => {
    open?.querySelector("form")?.requestSubmit();
    await Promise.resolve();
  });
  assert.deepEqual(
    calls
      .filter(
        ({ functionId }) => functionId === "connect::accounts::link-new-key"
      )
      .map(({ payload }) => payload),
    [{ account: "main", key: "new-key", service: "notes" }]
  );
});
