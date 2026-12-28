// @vitest-environment happy-dom
// A service that works in part without an account: its row says what works, and offers the account
// for what that adds.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import {
  accountsIn,
  buttonIn,
  dialog,
  dialogIsOpen,
  findButton,
  lineOf,
  pressIn,
} from "./flow-dom.ts";

const HAS = "This server's own connection";
const ACCOUNT = "Mesh account";
const ADDS = "managing devices and keys";
const ADD = "Add account for Mesh";
const ONLY_FOR = `This is only for ${ADDS}. The rest works without an account.`;

const CLIENT: ServiceEntry = {
  ...service("mesh", "Mesh", "key"),
  connecting: {
    adds: ADDS,
    key_from: { url: "https://mesh.example.com/clients" },
  },
  key_labels: { key: "Client secret", user: "Client ID" },
};
type State = NonNullable<ServiceEntry["without"]>["state"];

const withState = (
  state: State | undefined,
  entry: ServiceEntry = CLIENT
): ServiceEntry =>
  state === undefined ? entry : { ...entry, without: { has: HAS, state } };

const linked = (more: Partial<Account> = {}): Account => {
  const {
    identity_unknown: _unknown,
    key_unchecked: _unchecked,
    ...row
  } = keyAccount("mesh", "work");
  return {
    ...row,
    identity: { id: "work", name: "work" },
    named: true,
    proof: "proved",
    ...more,
  };
};

const draw = async (
  state: State | undefined,
  accounts: readonly Account[] = [],
  entry: ServiceEntry = CLIENT
) => {
  const reply = answers([]);
  const now = { state };
  const client = fakeConsole((id, payload) => {
    switch (id) {
      case "connect::services::list": {
        return { services: [withState(now.state, entry)] };
      }
      case "connect::accounts::list": {
        return { accounts };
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
  await vi.waitFor(() => {
    assert.ok(page.container.textContent.includes("Mesh"));
  });
  // The page has a row of its own for the password vault.
  searchList(page.container).find("Mesh");
  const under = async (label: string) => {
    const tab = [
      ...page.container.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find(({ textContent }) => textContent.startsWith(label));
    assert.ok(tab, label);
    await act(async () => {
      tab.click();
      await Promise.resolve();
    });
    const panel = page.container.querySelector(
      `[id="${tab.getAttribute("aria-controls") ?? ""}"]`
    );
    return panel?.textContent.includes("Mesh") === true;
  };
  return { ...page, now, under };
};

type Drawn = Awaited<ReturnType<typeof draw>>;

/** The tabs beside All that the row is under. */
const tabsOf = async ({ under }: Drawn) => {
  const found: string[] = [];
  for (const label of ["Needs attention", "Connected", "Available"]) {
    // eslint-disable-next-line no-await-in-loop -- one tab after the other
    if (await under(label)) {
      found.push(label);
    }
  }
  await under("All");
  return found;
};

const addButtons = (container: ParentNode) =>
  [...container.querySelectorAll("button")].filter(
    (each) => each.getAttribute("aria-label") === ADD
  );

test("what works stands first as connected with no menu, and under it the account with the row's one button", async () => {
  const page = await draw("working");
  const { container } = page;
  assert.deepEqual(accountsIn(container), [HAS, ACCOUNT]);
  assert.equal(lineOf(container, HAS).textContent, `${HAS}Connected`);
  assert.equal(
    findButton(lineOf(container, HAS), `More for ${HAS}`),
    undefined
  );
  assert.equal(
    lineOf(container, ACCOUNT).textContent,
    `${ACCOUNT}For ${ADDS}.Add account`
  );
  assert.equal(addButtons(container).length, 1);
  buttonIn(lineOf(container, ACCOUNT), ADD);
  assert.match(container.textContent, /1 of 1 connected\./u);
  assert.doesNotMatch(container.textContent, /Needs you/u);
  assert.deepEqual(await tabsOf(page), ["Connected"]);
  searchList(container).find("own connection");
  assert.match(container.textContent, /1 of 1 connected\./u);
});

test("the offer opens the form as it always was, which says what it is only for", async () => {
  const { container } = await draw("working");
  await pressIn(container, ADD);
  const text = dialog().textContent;
  assert.ok(text.includes(ONLY_FOR), text);
  assert.ok(text.indexOf(ONLY_FOR) < text.indexOf("Client ID"), text);
  assert.deepEqual(
    [...dialog().querySelectorAll("label")].map(
      ({ textContent }) => textContent
    ),
    ["Client ID", "Client secret"]
  );
  await pressIn(dialog(), "Cancel");
  assert.equal(dialogIsOpen(), false);
});

test("the form of a first OAuth app says it too", async () => {
  const { container } = await draw("working", [], {
    ...service("mesh", "Mesh", "sign_in"),
    connecting: { adds: ADDS },
  });
  await pressIn(container, ADD);
  assert.ok(dialog().textContent.includes(ONLY_FOR), dialog().textContent);
});

test("what doesn't work is an error that needs the person, and Check now asks again", async () => {
  const page = await draw("not_working");
  const { container, now } = page;
  assert.equal(
    lineOf(container, HAS).textContent,
    `${HAS}ErrorIt isn't working right now.Check now`
  );
  buttonIn(lineOf(container, ACCOUNT), ADD);
  assert.match(container.textContent, /0 of 1 connected, 1 needs attention\./u);
  assert.deepEqual(await tabsOf(page), ["Needs attention"]);
  // Nothing there asks for the account.
  assert.doesNotMatch(container.textContent, /Needs you/u);
  now.state = "working";
  await pressIn(lineOf(container, HAS), `Check now: ${HAS}`);
  await vi.waitFor(() => {
    assert.equal(lineOf(container, HAS).textContent, `${HAS}Connected`);
  });
});

test("what could not be checked says so, and counts as neither", async () => {
  const page = await draw("cant_check");
  assert.equal(
    lineOf(page.container, HAS).textContent,
    `${HAS}Couldn't check just now.Check now`
  );
  assert.match(page.container.textContent, /0 of 1 connected\./u);
  assert.deepEqual(await tabsOf(page), []);
});

test("with an account it stays first, and the account's line is what it is without it", async () => {
  const accounts = [linked()];
  const before = await draw(undefined, accounts);
  const alone = lineOf(before.container, "work").textContent;
  before.unmount();
  const page = await draw("working", accounts);
  const { container } = page;
  assert.deepEqual(accountsIn(container), [HAS, "work"]);
  assert.equal(lineOf(container, "work").textContent, alone);
  buttonIn(container, "More for work");
  assert.equal(addButtons(container).length, 1);
  assert.deepEqual(await tabsOf(page), ["Connected"]);
  await pressIn(container, ADD);
  assert.ok(dialog().textContent.includes(ONLY_FOR));
});

test("what doesn't work needs the person beside an account that does, and the account stays connected", async () => {
  const page = await draw("not_working", [linked()]);
  const { container } = page;
  assert.match(lineOf(container, HAS).textContent, /ErrorIt isn't working/u);
  assert.match(lineOf(container, "work").textContent, /Connected/u);
  assert.deepEqual(await tabsOf(page), ["Needs attention", "Connected"]);
});

test("an account that needs its person is said as ever beside what works", async () => {
  const page = await draw("working", [linked({ status: "needs_sign_in" })]);
  assert.match(lineOf(page.container, "work").textContent, /Needs sign-in/u);
  assert.deepEqual(await tabsOf(page), ["Needs attention", "Connected"]);
});

test("one whose account can't be connected yet still says what works, and why the account waits", async () => {
  const why = "It waits for a newer server.";
  const page = await draw("working", [], {
    ...CLIENT,
    connecting: { adds: ADDS, not_yet: why },
  });
  const { container } = page;
  assert.deepEqual(accountsIn(container), [HAS, ACCOUNT]);
  assert.deepEqual(await tabsOf(page), ["Connected"]);
  await pressIn(container, ADD);
  assert.ok(dialog().textContent.includes(why), dialog().textContent);
  assert.deepEqual([...dialog().querySelectorAll("input")], []);
});

test("a service that says nothing of it is drawn as before, whatever an account adds", async () => {
  const page = await draw(undefined);
  const { container } = page;
  assert.deepEqual(accountsIn(container), []);
  assert.equal(addButtons(container).length, 1);
  assert.doesNotMatch(container.textContent, /managing devices/u);
  assert.deepEqual(await tabsOf(page), ["Available"]);
  await pressIn(container, ADD);
  assert.doesNotMatch(dialog().textContent, /only for/u);
});
