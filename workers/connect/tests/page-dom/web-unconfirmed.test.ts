// @vitest-environment happy-dom
// The row of a web account whose sign-in could not be confirmed, and the row while a sign-in is
// still being checked.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { answers, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";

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
  return { called, list, page, text };
};

const CHECK = "Check the sign-in again for home at Network";
const AGAIN = "Sign in again for home at Network";
const DISCARD = "Discard the sign-in for home at Network";

test("the row says it could not be confirmed, with Check again before the lesser choices", async () => {
  const { list, page, text } = await mount();
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  assert.ok(text().includes(NOTE));
  assert.doesNotMatch(text(), /Needs sign-in/u);
  const labels = [...(list()?.querySelectorAll("li button") ?? [])].flatMap(
    (each) => {
      const label = each.getAttribute("aria-label") ?? "";
      return [CHECK, AGAIN, DISCARD].includes(label) ? [label] : [];
    }
  );
  assert.deepEqual(labels, [CHECK, AGAIN, DISCARD]);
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
    assert.equal(page.button(AGAIN).disabled, false);
  });
}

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
    assert.ok(!text().includes(NOTE));
  });
  assert.match(text(), /Connected/u);
});

test("Discard is one click", async () => {
  const { called, page } = await mount({
    answer: { "connect::accounts::web-discard": () => ({ discarded: true }) },
  });
  await vi.waitFor(() => {
    assert.equal(page.button(DISCARD).disabled, false);
  });
  await page.press(DISCARD);
  assert.deepEqual(called("connect::accounts::web-discard"), [key]);
});

test("while the sign-in is being checked the row says so and offers no other sign-in", async () => {
  const waiting = { service: site, state: "waiting" };
  const unsure = {
    reason: { key: "web-accounts.reason.not-confirmed", text: "" },
    service: site,
    state: "failed",
  };
  let ended = false;
  const { page, text } = await mount({
    stands: () => ({ status: "needs_sign_in" }),
    answer: {
      "connect::accounts::attempt": () => (ended ? unsure : waiting),
      "connect::accounts::web-continue": () => ({
        checking: true,
        continued: false,
      }),
    },
  });
  await vi.waitFor(() => {
    assert.equal(page.button(AGAIN).disabled, false);
  });
  await page.press(AGAIN);
  await page.press("I'm signed in to Network");
  await vi.waitFor(() => {
    assert.match(
      text(),
      /Still checking your sign-in\. One moment\. If the Browser panel still asks you for something, do that first\. If nothing happens, press “I'm signed in” again\./u
    );
  });
  assert.doesNotMatch(
    text(),
    /Sign in again|Reconnect|Connect it again|Reopen/u
  );
  // The result still ends the wait, though Continue was pressed since it began.
  await act(async () => {
    ended = true;
    await Promise.resolve();
  });
  await vi.waitFor(
    () => {
      assert.ok(text().includes(NOTE));
      assert.doesNotMatch(text(), /Still checking/u);
    },
    { timeout: 10_000 }
  );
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
    assert.equal(page.button(AGAIN).disabled, false);
  });
  await page.press(AGAIN);
  await page.press("I'm signed in to Network");
  await act(async () => {
    ended = true;
    await Promise.resolve();
  });
  await vi.waitFor(
    () => {
      assert.doesNotMatch(text(), /Still checking/u);
    },
    { timeout: 10_000 }
  );
  assert.doesNotMatch(text(), /still works/u);
});
