// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
// What a write changed never comes back as it was, also when the person left right after it; and
// what is never remembered: a sign-in under way, how a reset went, and anything of a team.
import assert from "node:assert/strict";

import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { callNow } from "iii-effect-ui";
import { typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test } from "vitest";

import {
  removeAccount,
  setEnabled,
  signInCancel,
  signInFinish,
  signInStart,
  signInStatus,
} from "../../src/accounts-contract.ts";
import { balanceRun } from "../../src/balance-contract.ts";
import { accountsList } from "../../src/contracts.ts";
import { resetsList, resetUse } from "../../src/resets-contract.ts";
import { fixtureAccounts, stamp } from "../../ui/fixtures/usage-rows.ts";
import { code, engine, settle, waits } from "./returning.ts";

const AMBER = "amber@example.com";
/** What its row is called: never the email, which stays covered. */
const AMBER_ROW = "account-1 (fixtur)";
const index = "fixture-1";
/** The count of resets the fixture's first account has. */
const COUNT = /2 resets · each refills the weekly limit/u;

const RESET = { outcome: "reset", provider: "claude" } as const;

type Tab = ReturnType<typeof engine>;
/** Presses Use one on the first account that has a reset, and says yes. */
const useOne = async (page: Awaited<ReturnType<Tab["visit"]>>) => {
  await page.press("Use one");
  await page.press("Use the reset");
  await settle();
};
const sent = async (work: Promise<unknown>) => {
  await work.catch(() => null);
};

for (const [name, write] of [
  [
    "an account turned on or off",
    async ({ host }: Tab) => {
      await sent(callNow(host.iii, setEnabled, { enabled: false, index }));
    },
  ],
  [
    "a removed account",
    async ({ host }: Tab) => {
      await sent(callNow(host.iii, removeAccount, { index }));
    },
  ],
  [
    "a sign-in finished by its address",
    async ({ host }: Tab) => {
      await sent(
        callNow(host.iii, signInFinish, {
          provider: "claude",
          redirectUrl: "http://localhost/callback?code=made-up",
          state: "made-up",
        })
      );
    },
  ],
  [
    "a sign-in the proxy finished itself",
    async ({ host }: Tab) => {
      await sent(callNow(host.iii, signInStatus, { state: "made-up" }));
    },
  ],
  [
    "a used reset",
    async ({ host }: Tab) => {
      await sent(
        callNow(host.iii, resetUse, { account: "a", index, offer: "week-2" })
      );
    },
  ],
] as const) {
  test(`${name} drops the accounts, their shares and their resets when the person leaves at once`, async () => {
    const tab = engine();
    const { hold, visit } = tab;
    const first = await visit();
    assert.match(first.row(AMBER_ROW), /58% left/u);
    hold();
    await write(tab);
    first.leave();
    const back = await visit();
    assert.equal(back.row(AMBER_ROW), "");
    assert.doesNotMatch(back.text(), /Worked out|refills the weekly limit/u);
    assert.match(back.usage(), /By lab/u);
  });
}

for (const write of [
  setEnabled,
  removeAccount,
  signInFinish,
  signInStatus,
  resetUse,
]) {
  test(`${write.id} heard from elsewhere drops them too`, async () => {
    const { hold, host, visit } = engine();
    const first = await visit();
    hold();
    await act(async () => {
      await host.fire(write.id);
    });
    first.leave();
    const back = await visit();
    assert.equal(back.row(AMBER_ROW), "");
    assert.doesNotMatch(back.text(), /Worked out|refills the weekly limit/u);
  });
}

test("a balance run drops the shares alone", async () => {
  const { hold, host, visit } = engine();
  const first = await visit();
  assert.match(first.text(), /Worked out/u);
  hold();
  await act(async () => {
    await host.fire(balanceRun.id);
  });
  first.leave();
  const back = await visit();
  assert.match(back.row(AMBER_ROW), /58% left/u);
  assert.doesNotMatch(back.text(), /Worked out/u);
});

test("pressing Turn off and leaving at once never brings the old row back", async () => {
  const { answers, hold, visit } = engine();
  const first = await visit();
  hold();
  answers(setEnabled, waits);
  await first.press("Turn off");
  first.leave();
  const back = await visit();
  assert.equal(back.row(AMBER_ROW), "");
});

const deviceSignIn = (answers: Tab["answers"], status: "ok" | "wait") => {
  answers(signInStart, () => ({
    flow: "device",
    provider: "claude",
    state: "made-up-state",
    url: "https://example.com/device",
    userCode: "BIRD-1234",
  }));
  answers(signInStatus, () => ({ status }));
  answers(signInCancel, () => ({ cancelled: true }));
};

test("a page left in the middle of a sign-in comes back without it", async () => {
  const { answers, host, visit } = engine();
  deviceSignIn(answers, "wait");
  const first = await visit();
  await first.press("Claude");
  assert.match(first.text(), /BIRD-1234/u);
  assert.ok(first.container.querySelector('a[href*="example.com/device"]'));
  first.leave();
  await settle(1000);
  assert.ok(
    host.calls.some(
      ({ functionId, payload }) =>
        functionId === signInCancel.id &&
        JSON.stringify(payload) === '{"state":"made-up-state"}'
    )
  );
  const back = await visit();
  assert.match(back.row(AMBER_ROW), /58% left/u);
  assert.doesNotMatch(back.text(), /BIRD-1234|Cancel/u);
  assert.equal(
    back.container.querySelector('a[href*="example.com/device"]'),
    null
  );
});

test("a sign-in begun over old accounts does not claim an account it cannot know is new", async () => {
  const { answers, answersAgain, hold, visit } = engine();
  // Added elsewhere since, so it is new to the page and not from the sign-in made here.
  answers(accountsList, () => ({
    accounts: fixtureAccounts.filter(({ email }) => email !== AMBER),
    instance: "fixture",
    observedAt: stamp(),
  }));
  const first = await visit();
  first.leave();
  deviceSignIn(answers, "ok");
  hold();
  const back = await visit();
  await back.press("Claude");
  answersAgain();
  await settle(3000);
  await settle();
  assert.match(back.row(AMBER_ROW), /58% left/u);
  assert.match(back.text(), /Signed in to Claude\./u);
  assert.match(back.text(), /may take a moment to list it/u);
});

test("an unanswered use stays said when the resets cannot be read, and how a use went is not remembered", async () => {
  const open = engine("open");
  const first = await open.visit();
  const warned = /A reset was sent .* and no answer came\./u;
  assert.match(first.row(AMBER_ROW), warned);
  first.leave();
  open.answers(resetsList, code("TIMEOUT"));
  const back = await open.visit();
  assert.match(back.row(AMBER_ROW), warned);
  assert.match(back.text(), /Limit resets read .* · Couldn’t read them again/u);
  assert.ok(back.locked("Use one").every(Boolean));
  back.leave();

  const used = engine();
  const page = await used.visit();
  await page.press("Use one");
  await page.press("Use the reset");
  await settle();
  assert.match(page.row(AMBER_ROW), /Reset used\./u);
  page.leave();
  const later = await used.visit();
  assert.doesNotMatch(later.row(AMBER_ROW), /Reset used\./u);
});

test("a lost answer is not covered by the count from before it, nor by a refused account list", async () => {
  const { answers, answersAgain, visit } = engine();
  const page = await visit();
  await page.press("Use one");
  answers(resetUse, () => ({ outcome: "no_answer", provider: "claude" }));
  answers(resetsList, code("TIMEOUT"));
  await page.press("Use the reset");
  await settle();
  assert.match(page.row(AMBER_ROW), /The reset may have been used/u);
  assert.doesNotMatch(page.row(AMBER_ROW), COUNT);
  answers(accountsList, () => {
    throw typedFailure(accountsList.id, {
      _tag: "ManagementRefused",
      instance: "fixture",
      reason: "",
      remembered: false,
      status: 401,
    });
  });
  await settle(60_000);
  assert.equal(page.row(AMBER_ROW), "");
  answersAgain([accountsList]);
  await settle(60_000);
  assert.match(page.row(AMBER_ROW), /The reset may have been used/u);
});

test("a use heard from another tab takes the count away when the resets cannot be read after it", async () => {
  const { answers, host, visit } = engine();
  const page = await visit();
  assert.match(page.row(AMBER_ROW), COUNT);
  answers(resetsList, code("TIMEOUT"));
  await page.press("Read resets again");
  await settle();
  // Nothing was used: the count stands, with when it was read.
  assert.match(page.row(AMBER_ROW), COUNT);
  assert.match(page.row(AMBER_ROW), /As of \d\d:\d\d/u);
  assert.ok(page.locked("Use one").every(Boolean));
  await act(async () => {
    await host.fire(resetUse.id);
  });
  await settle();
  assert.doesNotMatch(page.row(AMBER_ROW), COUNT);
  assert.match(
    page.row(AMBER_ROW),
    /Unknown: the gateway could not read them\./u
  );
});

test("Use one waits for this visit's accounts too, not only for the resets", async () => {
  const { answersAgain, hold, visit } = engine();
  const first = await visit();
  first.leave();
  hold([accountsList]);
  const back = await visit();
  assert.match(back.row(AMBER_ROW), COUNT);
  assert.ok(back.locked("Use one").length > 0);
  assert.ok(back.locked("Use one").every(Boolean));
  back.leave();
  answersAgain([accountsList]);
  const fresh = await visit();
  assert.ok(fresh.locked("Use one").some((locked) => !locked));
});

test("changed settings empty the open page, so nothing acts on another proxy's accounts", async () => {
  const { hold, host, visit } = engine();
  const page = await visit();
  assert.ok(page.locked("Remove").some((locked) => !locked));
  hold();
  await act(async () => {
    await host.fire("gateway::on-config-change");
  });
  await settle();
  assert.equal(page.row(AMBER_ROW), "");
  assert.deepEqual(page.locked("Remove"), []);
});

test("changed settings take the usage history of the place before off the open page", async () => {
  const { hold, host, visit } = engine();
  const page = await visit();
  assert.match(page.usage(), /By lab/u);
  hold();
  await act(async () => {
    await host.fire("gateway::on-config-change");
  });
  await settle();
  assert.equal(page.usage(), "");
});

test("a use under way stays busy through changed settings, and is not sent again", async () => {
  const { answers, host, visit } = engine();
  const page = await visit();
  const ends = Deferred.makeUnsafe<typeof RESET>();
  answers(resetUse, async () => await Effect.runPromise(Deferred.await(ends)));
  await useOne(page);
  assert.match(page.row(AMBER_ROW), /Using one…/u);
  await act(async () => {
    await host.fire("gateway::on-config-change");
  });
  await settle();
  assert.match(page.row(AMBER_ROW), COUNT);
  assert.match(page.row(AMBER_ROW), /Using one…/u);
  const own = page.container.querySelector(`li[aria-label="${AMBER_ROW}"]`);
  assert.ok(
    [...(own?.querySelectorAll("button") ?? [])]
      .filter(({ textContent }) => textContent === "Use one")
      .every(({ disabled }) => disabled)
  );
  await act(async () => {
    Deferred.doneUnsafe(ends, Effect.succeed(RESET));
    await Promise.resolve();
  });
  await settle();
  assert.doesNotMatch(page.row(AMBER_ROW), /Using one…/u);
});

test("while the resets are read again the row says when its count is from", async () => {
  const { hold, host, visit } = engine();
  const page = await visit();
  assert.doesNotMatch(page.row(AMBER_ROW), /As of/u);
  hold([resetsList]);
  await act(async () => {
    await host.fire(resetUse.id);
  });
  await settle();
  assert.match(page.row(AMBER_ROW), /As of \d\d:\d\d/u);
});

/** Sends a use, changes the settings before it answers, and lets it answer. */
const usedThroughSettings = async (after?: (tab: Tab) => void) => {
  const tab = engine();
  const page = await tab.visit();
  const ends = Deferred.makeUnsafe<typeof RESET>();
  tab.answers(
    resetUse,
    async () => await Effect.runPromise(Deferred.await(ends))
  );
  await useOne(page);
  after?.(tab);
  await act(async () => {
    await tab.host.fire("gateway::on-config-change");
  });
  await settle();
  await act(async () => {
    Deferred.doneUnsafe(ends, Effect.succeed(RESET));
    await Promise.resolve();
  });
  await settle();
  return page;
};

test("a use that ends under changed settings says how it went on its own account", async () => {
  const page = await usedThroughSettings();
  assert.match(page.row(AMBER_ROW), /Reset used\./u);
});

test("a use that ends under changed settings says nothing on another place's account", async () => {
  const page = await usedThroughSettings(({ answers }) => {
    answers(resetsList, () => ({
      accounts: [
        {
          account: "another-place",
          index,
          provider: "claude",
          resets: [],
          state: "read",
        },
      ],
      instance: "main",
      readAt: stamp(0),
    }));
  });
  assert.match(page.row(AMBER_ROW), /Limit resetsNone/u);
  assert.doesNotMatch(page.row(AMBER_ROW), /Using one…|Reset used/u);
});

test("a use refused for want of a connection says so also after changed settings", async () => {
  const { host, visit } = engine();
  const page = await visit();
  await act(async () => {
    await host.fire("gateway::on-config-change");
  });
  await settle();
  await page.press("Use one");
  await act(async () => {
    host.connection("disconnected");
    await Promise.resolve();
  });
  await page.press("Use the reset");
  await settle();
  assert.match(
    page.row(AMBER_ROW),
    /Nothing was sent: this page is not connected/u
  );
});
