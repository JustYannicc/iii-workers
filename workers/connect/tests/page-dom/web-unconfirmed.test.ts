// @vitest-environment happy-dom
// The row of a web account whose sign-in could not be confirmed, and the row while a sign-in is
// still being checked.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { answers, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import {
  dialogButtons,
  dialogNow,
  dialogText,
  menuOf,
  pressInDialog,
  pressInMenu,
} from "./one-dialog.ts";

const site = "network";
const key = { account: "home", service: site };
const NOTE =
  "We couldn't confirm the sign-in. If you finished it, press Check again; you don't have to sign in again. If you didn't, press Sign in again.";

type Reply = object | Promise<object>;

const UNCONFIRMED = {
  not_confirmed: true,
  reason: NOTE,
  status: "needs_sign_in",
};

const mount = async ({
  answer = {},
  stands = () => UNCONFIRMED,
}: {
  /** What connect answers by function, where a test answers differently. */
  readonly answer?: Readonly<Record<string, () => Reply>>;
  /** How the account stands, as the list says it. */
  readonly stands?: () => object;
} = {}) => {
  const reply = answers([]);
  const row = service(site, "Network", "web");
  const calls: [string, unknown][] = [];
  const client = fakeConsole(async (id, payload) => {
    if (id.startsWith("connect::accounts::web-")) {
      calls.push([id, payload]);
    }
    const given = answer[id];
    if (given !== undefined) {
      return await given();
    }
    switch (id) {
      case "connect::mcp-accounts::list": {
        return { services: [] };
      }
      case "connect::services::list": {
        return { services: [{ ...row, accounts: ["home"] }] };
      }
      case "connect::accounts::list": {
        return {
          accounts: [
            {
              ...key,
              connected_at: "2026-01-01T00:00:00Z",
              default: true,
              identity: { id: "network:home", name: "home" },
              labels: [],
              named: true,
              scopes: [],
              services: [site],
              sign_in_url: row.sign_in_url,
              ...stands(),
            },
          ],
        };
      }
      case "connect::accounts::web-sign-in": {
        return { ...key, attempt: "try", state: "signing_in", tab: "try" };
      }
      case "connect::accounts::attempt": {
        return { service: site, state: "waiting" };
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client, { panels: true });
  const { find, list } = searchList(page.container);
  find("Network");
  const text = () => list()?.textContent ?? "";
  const called = (id: string) =>
    calls.flatMap(([each, payload]) => (each === id ? [payload] : []));
  return { called, client, list, page, text };
};

const CHECK = "Check again: home";
const FINISH = "I'm signed in to Network";

/** The buttons of the accounts, by what they say. */
const offered = (list: Element | undefined) =>
  [...(list?.querySelectorAll("li li button") ?? [])].flatMap(
    ({ textContent }) => (textContent === "" ? [] : [textContent])
  );

test("the row says it could not be confirmed, with one button, which asks again", async () => {
  const { list, page, text } = await mount();
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  assert.match(text(), /Error/u);
  assert.match(text(), /Network did not confirm the sign-in\./u);
  assert.doesNotMatch(text(), /Needs sign-in/u);
  assert.deepEqual(offered(list()), ["Check again"]);
  // Another sign-in is the lesser choice, in the menu.
  const entries = await menuOf(page.press, "home");
  assert.ok(entries.includes("Sign in again"));
});

for (const [state, said] of [
  [{ state: "not_confirmed" }, /still couldn't confirm the sign-in/u],
  [{ state: "needs_sign_in" }, /can't be used any more\. Sign in again/u],
  [{ retry_after_s: 41, state: "too_soon" }, /Try again in 41 seconds/u],
  [{ state: "signing_in" }, /A sign-in is open\. Finish it there first/u],
] as const) {
  test(`Check again answered ${state.state} says what to do next`, async () => {
    const { called, page, text } = await mount({
      answer: { "connect::accounts::web-check": () => state },
    });
    await vi.waitFor(() => {
      assert.equal(page.button(CHECK).disabled, false);
    });
    await page.press(CHECK);
    await vi.waitFor(() => {
      assert.match(text(), said);
    });
    assert.deepEqual(called("connect::accounts::web-check"), [key]);
    // Said once, on the account it is about, which can be asked about again.
    assert.doesNotMatch(text(), /did not confirm the sign-in/u);
    assert.equal(page.button(CHECK).disabled, false);
  });
}

test("Check again is asked once, and the row says it is being checked", async () => {
  const answer = Promise.withResolvers<object>();
  const { called, list, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": async () => await answer.promise,
    },
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  const button = page.button(CHECK);
  await act(async () => {
    button.click();
    button.click();
    await Promise.resolve();
  });
  assert.match(text(), /Checking/u);
  assert.deepEqual(offered(list()), []);
  assert.deepEqual(called("connect::accounts::web-check"), [key]);
  await act(async () => {
    answer.resolve({ state: "not_confirmed" });
    await answer.promise;
  });
  await vi.waitFor(() => {
    assert.match(text(), /still couldn't confirm the sign-in/u);
  });
});

test("Check again that connects the account shows it connected", async () => {
  let connected = false;
  const { page, text } = await mount({
    stands: () =>
      connected ? { proof: "proved", status: "connected" } : UNCONFIRMED,
    answer: {
      "connect::accounts::web-check": () => {
        connected = true;
        return { state: "connected" };
      },
    },
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(() => {
    assert.match(text(), /Connected/u);
  });
  assert.doesNotMatch(text(), /confirm the sign-in/u);
});

const DROP = "Only drop the new sign-in";

test("Remove offers to drop only the new sign-in, and says what the account then does", async () => {
  const removed: unknown[] = [];
  const { called, page } = await mount({
    answer: {
      "connect::accounts::remove": () => {
        removed.push(key);
        return { account: "home", removed: true, service: site };
      },
      "connect::accounts::web-discard": () => ({ discarded: true }),
    },
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await pressInMenu(page.press, "home", "Remove");
  assert.match(dialogText(), /goes on with its earlier one/u);
  await pressInDialog(DROP);
  assert.deepEqual(called("connect::accounts::web-discard"), [key]);
  assert.deepEqual(removed, []);
  assert.equal(dialogNow(), undefined);
  await pressInMenu(page.press, "home", "Remove");
  await pressInDialog("Remove");
  assert.deepEqual(removed, [key]);
});

test("an account with nothing unconfirmed is only removed", async () => {
  const { page } = await mount({ stands: () => ({ status: "connected" }) });
  await vi.waitFor(() => {
    assert.equal(page.button("More for home").disabled, false);
  });
  await pressInMenu(page.press, "home", "Remove");
  assert.deepEqual(dialogButtons(), ["Close", "Cancel", "Remove"]);
});

test("while the sign-in is being checked the row says so and offers no other sign-in", async () => {
  const waiting = { service: site, state: "waiting" };
  const unsure = {
    reason: { key: "web-accounts.reason.not-confirmed", text: "" },
    service: site,
    state: "failed",
  };
  let ended = false;
  const { client, list, page, text } = await mount({
    stands: () => (ended ? UNCONFIRMED : { status: "needs_sign_in" }),
    answer: {
      "connect::accounts::attempt": () => (ended ? unsure : waiting),
      "connect::accounts::web-continue": () => ({
        checking: true,
        continued: false,
      }),
    },
  });
  await vi.waitFor(() => {
    assert.equal(page.button("Sign in again: home").disabled, false);
  });
  await page.press("Sign in again: home");
  await page.press(FINISH);
  await vi.waitFor(() => {
    assert.match(
      text(),
      /Checking that it works\.If the tab asks for something else, do that and press I'm signed in again\./u
    );
  });
  assert.deepEqual(offered(list()), []);
  assert.doesNotMatch(text(), /Try again/u);
  assert.equal(dialogNow(), undefined);
  // The result still ends the wait, though Continue was pressed since it began.
  await act(async () => {
    ended = true;
    await Promise.resolve();
  });
  await vi.waitFor(
    () => {
      assert.ok(text().includes(NOTE));
      assert.doesNotMatch(text(), /Checking that it works/u);
    },
    { timeout: 10_000 }
  );
  // Connect raises the account's event, and the lists then say it on the account: once.
  await act(async () => {
    await client.fire("connect::accounts::on-changed", {
      ...key,
      at: "2026-01-01T00:00:00Z",
      message: NOTE,
      not_confirmed: true,
      status: "needs_sign_in",
    });
  });
  await vi.waitFor(() => {
    assert.deepEqual(offered(list()), ["Check again"]);
  });
  assert.ok(!text().includes(NOTE));
  assert.match(text(), /did not confirm the sign-in/u);
});

test("a row whose account needs a sign-in never says that the one from before still works", async () => {
  let ended = false;
  const { page, text } = await mount({
    stands: () => ({ status: "needs_sign_in" }),
    answer: {
      "connect::accounts::attempt": () =>
        ended
          ? {
              reason: {
                key: "web-accounts.reason.not-confirmed-connected",
                text: "",
              },
              service: site,
              state: "failed",
            }
          : { service: site, state: "waiting" },
      "connect::accounts::web-continue": () => ({ continued: true }),
    },
  });
  await vi.waitFor(() => {
    assert.equal(page.button("Sign in again: home").disabled, false);
  });
  await page.press("Sign in again: home");
  await page.press(FINISH);
  await act(async () => {
    ended = true;
    await Promise.resolve();
  });
  await vi.waitFor(
    () => {
      assert.doesNotMatch(text(), /Checking that it works/u);
    },
    { timeout: 10_000 }
  );
  assert.doesNotMatch(text(), /still works/u);
});
