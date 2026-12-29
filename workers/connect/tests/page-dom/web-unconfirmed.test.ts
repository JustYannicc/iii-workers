// @vitest-environment happy-dom
// The row of a web account whose sign-in could not be confirmed, and the row while a sign-in is
// still being checked.
import assert from "node:assert/strict";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { answers, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import { broadcast } from "./named-world.ts";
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

/** Which account a call is about, where it names one. */
const accountIn = Schema.decodeUnknownOption(
  Schema.Struct({ account: Schema.String })
);

const SINCE = "2026-01-02T00:00:00Z";
const UNCONFIRMED = {
  kept_sign_in: { since: SINCE },
  not_confirmed: true,
  reason: NOTE,
  status: "needs_sign_in",
};

const mount = async ({
  answer = {},
  other,
  stands = () => UNCONFIRMED,
}: {
  /** What connect answers by function, where a test answers differently. */
  readonly answer?: Readonly<Record<string, (account: string) => Reply>>;
  /** How a second account, "work", stands, where there is one. */
  readonly other?: () => object;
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
      return await given(
        Option.match(accountIn(payload), {
          onNone: () => "",
          onSome: ({ account }) => account,
        })
      );
    }
    switch (id) {
      case "connect::mcp-accounts::list": {
        return { services: [] };
      }
      case "connect::services::list": {
        const accounts = other === undefined ? ["home"] : ["home", "work"];
        return { services: [{ ...row, accounts }] };
      }
      case "connect::accounts::list": {
        return {
          accounts: [
            { account: "home", now: stands },
            { account: "work", now: other },
          ].flatMap(({ account, now }) =>
            now === undefined
              ? []
              : [
                  {
                    account,
                    connected_at: "2026-01-01T00:00:00Z",
                    default: account === "home",
                    identity: { id: `network:${account}`, name: account },
                    labels: [],
                    named: true,
                    scopes: [],
                    service: site,
                    services: [site],
                    sign_in_url: row.sign_in_url,
                    ...now(),
                  },
                ]
          ),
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
  /** What stands on one account's own lines. */
  const accountText = (account = "home") =>
    [...(list()?.querySelectorAll("li li") ?? [])].find(
      (item) =>
        item.querySelector(`button[aria-label^="More for "]`) !== null &&
        item.textContent.startsWith(account)
    )?.textContent ?? "";
  return { accountText, called, client, list, page, text };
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
    assert.equal(text().split(said).length, 2);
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

/** An account that works, beside a new sign-in of it the site did not confirm. */
const WORKS = {
  proof: "proved",
  proved_at: "2026-01-01T00:00:00Z",
  status: "connected",
};
const WITH_KEPT = { ...WORKS, kept_sign_in: { since: SINCE } };
const CHECKED = { kept_sign_in: { checking: true, since: SINCE } } as const;
const WITH_CHECKED = { ...WORKS, ...CHECKED };
const NEEDS_PERSON = { proof: "refused", status: "needs_sign_in" };
const ENDS = {
  at: "2099-12-25T12:00:00.000Z",
  latest: false,
  soon: true,
} as const;
const OLD_WORKS = "The one from before still works.";
const CHECK_NOW = "Check now: home";

test("an account that works says that its new sign-in could not be confirmed, with one button that asks about that", async () => {
  const answer = Promise.withResolvers<object>();
  const { called, list, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": async () => await answer.promise,
    },
    stands: () => WITH_KEPT,
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  assert.match(text(), /Connected/u);
  assert.match(text(), /We couldn't confirm the new sign-in\./u);
  // Check now would ask about the same sign-in.
  assert.deepEqual(offered(list()), ["Check again"]);
  const button = page.button(CHECK);
  await act(async () => {
    button.click();
    button.click();
    await Promise.resolve();
  });
  assert.equal(page.button(CHECK).disabled, true);
  assert.deepEqual(offered(list()), ["Checking…"]);
  await act(async () => {
    answer.resolve({ state: "not_confirmed" });
    await answer.promise;
  });
  await vi.waitFor(() => {
    assert.match(text(), /still couldn't confirm the sign-in/u);
  });
  assert.deepEqual(called("connect::accounts::web-check"), [key]);
  // Said once, on the account, in place of what it said before.
  assert.equal(text().match(/confirm the/gu)?.length, 1);
  assert.match(text(), /Connected/u);
});

/** Who an account is that nobody named: it goes by its email, on a shared screen by a stand-in. */
const byEmail = (name: string) => ({
  identity: { id: `network:${name}`, name },
  named: false,
});

test.each([
  ["ada@example.com", false],
  ["Account 1", true],
])(
  "a kept sign-in names its account as the page does, on its line and out loud: %s",
  async (name, live) => {
    if (live) {
      await broadcast();
    }
    const { called, page, text } = await mount({
      answer: {
        "connect::accounts::web-check": () => ({ state: "not_confirmed" }),
      },
      other: () => ({ ...WORKS, ...byEmail("bo@example.com") }),
      stands: () => ({ ...WITH_KEPT, ...byEmail("ada@example.com") }),
    });
    const check = `Check again: ${name} at Network`;
    await vi.waitFor(() => {
      assert.equal(page.button(check).disabled, false);
    });
    await page.press(check);
    await vi.waitFor(() => {
      assert.match(text(), /still couldn't confirm the sign-in/u);
    });
    assert.deepEqual(called("connect::accounts::web-check"), [key]);
    const aloud = [...page.said.values()].join(" ");
    assert.ok(
      aloud.includes(`${name} · We still couldn't confirm the sign-in`),
      aloud
    );
    assert.equal(/example\.com/u.test(aloud), !live);
  }
);

test("a new sign-in that turns out to be no good leaves the account as it was, and says so once", async () => {
  let isKept = true;
  const { list, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": () => {
        isKept = false;
        return { state: "dropped" };
      },
    },
    stands: () => (isKept ? WITH_KEPT : WORKS),
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(() => {
    assert.deepEqual(offered(list()), ["Check now"]);
  });
  assert.match(text(), /The new sign-in can't be used\./u);
  assert.equal(text().split(OLD_WORKS).length, 2);
  assert.match(text(), /Connected/u);
});

test("while the new sign-in is checked, whoever asked for it, the account that works says so and offers no second check", async () => {
  let isChecked = true;
  const { client, list, page, text } = await mount({
    stands: () => (isChecked ? WITH_CHECKED : WITH_KEPT),
  });
  await vi.waitFor(() => {
    assert.match(text(), /The new sign-in is being checked\./u);
  });
  assert.equal(page.button(CHECK).disabled, true);
  assert.deepEqual(offered(list()), ["Checking…"]);
  assert.match(text(), /Connected/u);
  isChecked = false;
  await act(async () => {
    await client.fire("connect::accounts::on-checks-finished", {});
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
});

/** The button of the list at the top for an account, where it lists it. */
const topButton = (container: HTMLElement) =>
  [...container.querySelectorAll("button")].find((button) =>
    (button.getAttribute("aria-label") ?? "").startsWith(
      "Sign in again: Network"
    )
  );

test("the list at the top starts no other sign-in of an account while its own is being checked", async () => {
  let isChecked = false;
  const answer = Promise.withResolvers<object>();
  const { called, client, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": async () => await answer.promise,
    },
    stands: () => ({
      ...UNCONFIRMED,
      kept_sign_in: isChecked
        ? { checking: true, since: SINCE }
        : { since: SINCE },
    }),
  });
  await vi.waitFor(() => {
    assert.equal(topButton(page.container) === undefined, false);
  });
  const top = topButton(page.container);
  // It asks about the sign-in there is.
  await act(async () => {
    top?.click();
    await Promise.resolve();
  });
  assert.match(text(), /Checking/u);
  // Pressed again, once a double press is over, it starts none beside that.
  let heard = 0;
  page.container.addEventListener("click", () => {
    heard += 1;
  });
  await vi.waitFor(async () => {
    await act(async () => {
      top?.click();
      await Promise.resolve();
    });
    assert.equal(heard, 1);
  });
  assert.match(text(), /Checking/u);
  assert.equal(dialogNow() === undefined, true);
  assert.deepEqual(called("connect::accounts::web-check"), [key]);
  // Asked elsewhere, only the list says so: nothing is asked of the person meanwhile.
  isChecked = true;
  await act(async () => {
    await client.fire("connect::accounts::on-checks-finished", {});
  });
  await vi.waitFor(() => {
    assert.equal(topButton(page.container) === undefined, true);
  });
  assert.deepEqual(called("connect::accounts::web-sign-in"), []);
});

test("what another account's check says stays off the line of the sign-in that is kept", async () => {
  const { page, text } = await mount({
    answer: {
      "connect::accounts::web-check": (account) =>
        account === "home"
          ? { state: "not_confirmed" }
          : { state: "signing_in" },
    },
    other: () => WORKS,
    stands: () => WITH_KEPT,
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(() => {
    assert.match(text(), /still couldn't confirm the sign-in/u);
  });
  await page.press("Check now: work");
  await vi.waitFor(() => {
    assert.match(page.container.textContent, /A sign-in is open\./u);
  });
  const line = page.button(CHECK).parentElement?.textContent ?? "";
  assert.match(line, /still couldn't confirm the sign-in/u);
  assert.doesNotMatch(line, /A sign-in is open/u);
});

test("two accounts are asked about at once, and each has its own answer", async () => {
  const answered = {
    home: Promise.withResolvers<object>(),
    work: Promise.withResolvers<object>(),
  };
  const { called, page } = await mount({
    answer: {
      "connect::accounts::web-check": async (account) =>
        await (account === "home" ? answered.home : answered.work).promise,
    },
    other: () => WITH_KEPT,
    stands: () => WITH_KEPT,
  });
  const work = "Check again: work";
  await vi.waitFor(() => {
    assert.equal(page.button(work).disabled, false);
  });
  await page.press(CHECK);
  await page.press(work);
  assert.deepEqual(called("connect::accounts::web-check"), [
    key,
    { account: "work", service: site },
  ]);
  await act(async () => {
    answered.work.resolve({ retry_after_s: 41, state: "too_soon" });
    await answered.work.promise;
  });
  await vi.waitFor(() => {
    assert.equal(page.button(work).disabled, false);
  });
  const lineOf = (name: string) =>
    page.button(name).parentElement?.textContent ?? "";
  assert.match(lineOf(work), /Try again in 41 seconds/u);
  assert.equal(page.button(CHECK).disabled, true);
  assert.doesNotMatch(lineOf(CHECK), /41 seconds/u);
  await act(async () => {
    answered.home.resolve({ state: "not_confirmed" });
    await answered.home.promise;
  });
  await vi.waitFor(() => {
    assert.match(lineOf(CHECK), /still couldn't confirm the sign-in/u);
  });
  // The one answered first keeps what was said of it.
  assert.match(lineOf(work), /Try again in 41 seconds/u);
});

for (const [name, other] of [
  ["works too", WITH_KEPT],
  ["waits for its person", UNCONFIRMED],
] as const) {
  test(`what became of a new sign-in is said where another account that keeps one ${name}`, async () => {
    let isKept = true;
    const { accountText, page, text } = await mount({
      answer: {
        "connect::accounts::web-check": () => {
          isKept = false;
          return { state: "dropped" };
        },
      },
      other: () => other,
      stands: () => (isKept ? WITH_KEPT : WORKS),
    });
    await vi.waitFor(() => {
      assert.equal(page.button(CHECK).disabled, false);
    });
    await page.press(CHECK);
    await vi.waitFor(() => {
      assert.match(accountText(), /The new sign-in can't be used\./u);
    });
    assert.equal(text().split("can't be used").length, 2);
  });
}

test("a sign-in that can't be used any more is said of its account where there are several", async () => {
  let isKept = true;
  const { accountText, page } = await mount({
    answer: {
      "connect::accounts::web-check": () => {
        isKept = false;
        return { state: "needs_sign_in" };
      },
    },
    other: () => WORKS,
    stands: () => (isKept ? UNCONFIRMED : NEEDS_PERSON),
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(() => {
    assert.match(accountText(), /This sign-in can't be used any more\./u);
  });
});

test("what a check said goes with the sign-in it was about, and is not said of the next one", async () => {
  const stages = [
    WITH_KEPT,
    WORKS,
    { ...WORKS, kept_sign_in: { since: "2026-01-03T00:00:00Z" } },
  ];
  let stage = 0;
  const { client, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": () => ({ state: "not_confirmed" }),
    },
    stands: () => stages[stage] ?? WORKS,
  });
  const readAgain = async () => {
    await act(async () => {
      await client.fire("connect::accounts::on-checks-finished", {});
    });
  };
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(() => {
    assert.match(text(), /still couldn't confirm the sign-in/u);
  });
  stage = 1;
  await readAgain();
  // The page reads its lists at most once a second.
  await vi.waitFor(
    () => {
      assert.doesNotMatch(text(), /confirm the/u);
    },
    { timeout: 5000 }
  );
  stage = 2;
  await readAgain();
  await vi.waitFor(
    () => {
      assert.match(text(), /We couldn't confirm the new sign-in\./u);
    },
    { timeout: 5000 }
  );
  assert.doesNotMatch(text(), /still couldn't/u);
});

test("what a check said is not said of a sign-in kept in the place of the one it was about", async () => {
  let since = SINCE;
  const { client, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": () => ({ state: "not_confirmed" }),
    },
    stands: () => ({ ...WORKS, kept_sign_in: { since } }),
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(() => {
    assert.match(text(), /still couldn't confirm the sign-in/u);
  });
  since = "2026-01-03T00:00:00Z";
  await act(async () => {
    await client.fire("connect::accounts::on-checks-finished", {});
  });
  await vi.waitFor(
    () => {
      assert.doesNotMatch(text(), /still couldn't/u);
    },
    { timeout: 5000 }
  );
  assert.match(text(), /We couldn't confirm the new sign-in\./u);
});

test("while a sign-in is checked again elsewhere the row says that alone, and the answer after it", async () => {
  let isChecked = false;
  const { accountText, client, page } = await mount({
    answer: {
      "connect::accounts::web-check": () => ({ state: "not_confirmed" }),
    },
    stands: () => (isChecked ? { ...UNCONFIRMED, ...CHECKED } : UNCONFIRMED),
  });
  const readAgain = async () => {
    await act(async () => {
      await client.fire("connect::accounts::on-checks-finished", {});
    });
  };
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(() => {
    assert.match(accountText(), /still couldn't confirm the sign-in/u);
  });
  isChecked = true;
  await readAgain();
  await vi.waitFor(
    () => {
      assert.match(accountText(), /Checking/u);
    },
    { timeout: 5000 }
  );
  assert.doesNotMatch(accountText(), /still couldn't/u);
  isChecked = false;
  await readAgain();
  await vi.waitFor(
    () => {
      assert.match(accountText(), /still couldn't confirm the sign-in/u);
    },
    { timeout: 5000 }
  );
});

for (const { after, answered, before, said } of [
  {
    after: WORKS,
    answered: { state: "dropped" },
    before: WITH_CHECKED,
    said: /The new sign-in can't be used\./u,
  },
  {
    after: NEEDS_PERSON,
    answered: { state: "needs_sign_in" },
    before: { ...UNCONFIRMED, ...CHECKED },
    said: /This sign-in can't be used any more\./u,
  },
  {
    after: WITH_KEPT,
    answered: { state: "not_confirmed" },
    before: WITH_CHECKED,
    said: /still couldn't confirm the sign-in/u,
  },
] as const) {
  test(`the answer ${answered.state} stays where the list still says for a moment that the check goes on`, async () => {
    const lists = [WITH_KEPT, before, after];
    let at = 0;
    let seen = 0;
    const { accountText, client, page } = await mount({
      answer: {
        "connect::accounts::web-check": () => {
          at = 1;
          return answered;
        },
      },
      stands: () => {
        seen += at === 1 ? 1 : 0;
        return lists[at] ?? after;
      },
    });
    await vi.waitFor(() => {
      assert.equal(page.button(CHECK).disabled, false);
    });
    await page.press(CHECK);
    await vi.waitFor(
      () => {
        assert.equal(seen > 0, true);
        assert.match(accountText(), /[Cc]hecking|being checked/u);
      },
      { timeout: 5000 }
    );
    at = 2;
    await act(async () => {
      await client.fire("connect::accounts::on-checks-finished", {});
    });
    await vi.waitFor(
      () => {
        assert.match(accountText(), said);
      },
      { timeout: 5000 }
    );
  });
}

test("Check now says no more that the old sign-in works once that one has ended", async () => {
  let hasEnded = false;
  const { client, page, text } = await mount({
    answer: { "connect::accounts::web-check": () => ({ state: "dropped" }) },
    stands: () => (hasEnded ? NEEDS_PERSON : WORKS),
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK_NOW).disabled, false);
  });
  await page.press(CHECK_NOW);
  await vi.waitFor(() => {
    assert.equal(text().includes(OLD_WORKS), true);
  });
  hasEnded = true;
  await act(async () => {
    await client.fire("connect::accounts::on-checks-finished", {});
  });
  await vi.waitFor(
    () => {
      assert.equal(text().includes(OLD_WORKS), false);
    },
    { timeout: 5000 }
  );
});

test("two new sign-ins that are no good are each said of their account", async () => {
  const kept = { home: true, work: true };
  const { accountText, page } = await mount({
    answer: {
      "connect::accounts::web-check": (account) => {
        kept[account === "home" ? "home" : "work"] = false;
        return { state: "dropped" };
      },
    },
    other: () => (kept.work ? WITH_KEPT : WORKS),
    stands: () => (kept.home ? WITH_KEPT : WORKS),
  });
  await vi.waitFor(() => {
    assert.equal(page.button("Check again: work").disabled, false);
  });
  await page.press(CHECK);
  await page.press("Check again: work");
  await vi.waitFor(
    () => {
      assert.match(accountText("home"), /The new sign-in can't be used\./u);
      assert.match(accountText("work"), /The new sign-in can't be used\./u);
      // Nothing is left to ask about.
      assert.throws(() => page.button(CHECK));
    },
    { timeout: 5000 }
  );
});

test("an account renamed while it is asked about has its answer all the same", async () => {
  const answer = Promise.withResolvers<object>();
  let isRenamed = false;
  let isKept = true;
  const { accountText, client, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": async () => await answer.promise,
    },
    other: () => WITH_KEPT,
    stands: () => ({
      ...(isKept ? WITH_KEPT : WORKS),
      ...(isRenamed && { title: "House" }),
    }),
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  isRenamed = true;
  await act(async () => {
    await client.fire("connect::accounts::on-checks-finished", {});
  });
  await vi.waitFor(
    () => {
      assert.match(text(), /House/u);
    },
    { timeout: 5000 }
  );
  isKept = false;
  await act(async () => {
    answer.resolve({ state: "dropped" });
    await answer.promise;
  });
  await vi.waitFor(() => {
    assert.match(accountText("House"), /The new sign-in can't be used\./u);
  });
});

const breaks = async (): Promise<object> => {
  await Promise.resolve();
  throw new Error("away");
};

test("what fails of another account is said, also where a check failed with the same words", async () => {
  const { accountText, page, text } = await mount({
    answer: { "connect::accounts::web-check": breaks },
    other: () => WORKS,
    stands: () => WITH_KEPT,
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  const before = accountText();
  await page.press(CHECK);
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
    assert.notEqual(accountText(), before);
  });
  const once = text().length;
  await page.press("Check now: work");
  await vi.waitFor(() => {
    assert.equal(text().length > once, true);
  });
});

test("that a sign-in is open is said no more once it was cancelled", async () => {
  let isOpen = false;
  const { accountText, client, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": () => ({ state: "signing_in" }),
    },
    stands: () => ({
      ...WITH_KEPT,
      ...(isOpen && {
        signing_in: { id: "s1", service: site, tab: "tab-1" },
      }),
    }),
  });
  const readAgain = async () => {
    await act(async () => {
      await client.fire("connect::accounts::on-checks-finished", {});
    });
  };
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(() => {
    assert.match(text(), /A sign-in is open\. Finish it there first\./u);
  });
  isOpen = true;
  await readAgain();
  await vi.waitFor(
    () => {
      assert.doesNotMatch(accountText(), /confirm the|Finish it there/u);
    },
    { timeout: 5000 }
  );
  isOpen = false;
  await readAgain();
  await vi.waitFor(
    () => {
      assert.match(accountText(), /We couldn't confirm the new sign-in\./u);
    },
    { timeout: 5000 }
  );
  assert.doesNotMatch(text(), /Finish it there/u);
});

test("an account that is connected by now says nothing of a sign-in that can't be used", async () => {
  const stages = [UNCONFIRMED, NEEDS_PERSON, WORKS];
  let stage = 0;
  const { accountText, client, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": () => {
        stage = 1;
        return { state: "needs_sign_in" };
      },
    },
    stands: () => stages[stage] ?? WORKS,
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(
    () => {
      assert.match(accountText(), /Needs sign-in/u);
    },
    { timeout: 5000 }
  );
  assert.match(accountText(), /This sign-in can't be used any more\./u);
  stage = 2;
  await act(async () => {
    await client.fire("connect::accounts::on-checks-finished", {});
  });
  await vi.waitFor(
    () => {
      assert.match(accountText(), /Connected/u);
    },
    { timeout: 5000 }
  );
  assert.doesNotMatch(text(), /can't be used/u);
});

test("a check that goes on is said where the list can't say it", async () => {
  const { text, page } = await mount({
    answer: {
      "connect::accounts::web-check": () => ({ state: "still_checking" }),
    },
    // As a web-sessions from before kept sign-ins were listed has it.
    stands: () => ({
      not_confirmed: true,
      reason: NOTE,
      status: "needs_sign_in",
    }),
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(() => {
    assert.match(text(), /taking longer than usual/u);
  });
});

test("an account that ends soon signs in again from the list at the top while it is not proven yet", async () => {
  const { called, page } = await mount({
    stands: () => ({ ends: ENDS, proof: "checking", status: "connected" }),
  });
  await vi.waitFor(() => {
    assert.equal(topButton(page.container) === undefined, false);
  });
  await act(async () => {
    topButton(page.container)?.click();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.equal(called("connect::accounts::web-sign-in").length, 1);
  });
});

test("an account that ends soon starts no other sign-in while its new one is being checked", async () => {
  let isChecked = false;
  const answer = Promise.withResolvers<object>();
  const { called, client, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": async () => await answer.promise,
    },
    stands: () => ({ ...(isChecked ? WITH_CHECKED : WITH_KEPT), ends: ENDS }),
  });
  const again = "Sign in again: home";
  await vi.waitFor(() => {
    assert.equal(page.button(again).disabled, false);
  });
  await page.press(CHECK);
  assert.equal(page.button(again).disabled, true);
  await act(async () => {
    topButton(page.container)?.click();
    await Promise.resolve();
  });
  assert.equal(dialogNow() === undefined, true);
  isChecked = true;
  await act(async () => {
    answer.resolve({ state: "still_checking" });
    await answer.promise;
    await client.fire("connect::accounts::on-checks-finished", {});
  });
  await vi.waitFor(() => {
    assert.match(text(), /The new sign-in is being checked\./u);
  });
  assert.equal(page.button(again).disabled, true);
  assert.deepEqual(called("connect::accounts::web-sign-in"), []);
});

test("a check that goes on is no failure: the row says so until the list says it is done", async () => {
  let isChecked = false;
  const { client, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": () => {
        isChecked = true;
        return { state: "still_checking" };
      },
    },
    stands: () => (isChecked ? WITH_CHECKED : WITH_KEPT),
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(() => {
    assert.match(text(), /The new sign-in is being checked\./u);
  });
  isChecked = false;
  await act(async () => {
    await client.fire("connect::accounts::on-checks-finished", {});
  });
  await vi.waitFor(() => {
    assert.match(text(), /We couldn't confirm the new sign-in\./u);
  });
  assert.equal(page.button(CHECK).disabled, false);
  assert.doesNotMatch(text(), /taking longer/u);
});

test("a new sign-in that is no good is said of its account, and not that the old one works once it has ended", async () => {
  let isKept = true;
  let hasEnded = false;
  const { accountText, client, page, text } = await mount({
    answer: {
      "connect::accounts::web-check": () => {
        isKept = false;
        return { state: "dropped" };
      },
    },
    other: () => NEEDS_PERSON,
    stands: () => {
      if (hasEnded) {
        return NEEDS_PERSON;
      }
      return isKept ? WITH_KEPT : WORKS;
    },
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await page.press(CHECK);
  await vi.waitFor(() => {
    // Another account that needs its person hides nothing of this one.
    assert.match(accountText(), /The new sign-in can't be used\./u);
  });
  hasEnded = true;
  await act(async () => {
    await client.fire("connect::accounts::on-checks-finished", {});
  });
  await vi.waitFor(() => {
    assert.equal(text().includes(OLD_WORKS), false);
  });
});

test("an account that needs its person says that its sign-in is being checked, not that it failed", async () => {
  const { list, text } = await mount({
    stands: () => ({
      ...UNCONFIRMED,
      kept_sign_in: { checking: true, since: SINCE },
    }),
  });
  await vi.waitFor(() => {
    assert.match(text(), /Checking/u);
  });
  assert.doesNotMatch(text(), /Error|did not confirm/u);
  assert.deepEqual(offered(list()), []);
});

test("Remove offers to drop only the new sign-in of an account that works too", async () => {
  const { called, page } = await mount({
    answer: {
      "connect::accounts::web-discard": () => ({ discarded: true }),
    },
    stands: () => WITH_KEPT,
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await pressInMenu(page.press, "home", "Remove");
  await pressInDialog(DROP);
  assert.deepEqual(called("connect::accounts::web-discard"), [key]);
});

test("an unconfirmed account with no sign-in kept is asked about again, and has none to drop", async () => {
  const { page } = await mount({
    stands: () => ({
      not_confirmed: true,
      reason: NOTE,
      status: "needs_sign_in",
    }),
  });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK).disabled, false);
  });
  await pressInMenu(page.press, "home", "Remove");
  assert.deepEqual(dialogButtons(), ["Close", "Cancel", "Remove"]);
});

test("an account that works with nothing kept beside it says nothing of a new sign-in", async () => {
  const { page, text } = await mount({ stands: () => WORKS });
  await vi.waitFor(() => {
    assert.equal(page.button(CHECK_NOW).disabled, false);
  });
  assert.doesNotMatch(text(), /new sign-in/u);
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
