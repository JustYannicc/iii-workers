// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
// Using the proposed shares from the Models page, and stopping: what is asked first, what is sent,
// and what the card says afterwards.
import assert from "node:assert/strict";

import { typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test } from "vitest";

import {
  balanceApply,
  balanceExplain,
  balanceRun,
} from "../../src/balance-contract.ts";
import { accountsList } from "../../src/contracts.ts";
import { present } from "../../src/fields.ts";
import { stamp } from "../../ui/fixtures/usage-rows.ts";
import { code, engine, settle, waits } from "./returning.ts";

type Tab = ReturnType<typeof engine>;
type Explained = typeof balanceExplain.output.Type;

const START = "Use these shares";
const STOP = "Stop using them";

const sent = ({ host }: Tab) =>
  host.calls
    .filter(({ functionId }) => functionId === balanceApply.id)
    .map(({ payload }) => payload);

const vendor = (
  kind: string,
  fields: Partial<Explained["vendors"][number]> = {}
): Explained["vendors"][number] => ({
  accounts: [
    {
      index: `${kind}-1`,
      label: `${kind}-one`,
      reason: "reading",
      share: 1,
      usable: true,
      weight: 100,
      why: "",
    },
  ],
  even: false,
  kind,
  mode: "watch",
  trigger: [],
  workedOutAt: stamp(-120_000),
  ...fields,
});

const explains = (
  { answers }: Tab,
  providers: readonly string[] | undefined,
  more: Partial<Explained> = {}
) => {
  answers(balanceExplain, () => ({
    ...present({
      applying:
        providers === undefined
          ? undefined
          : { notes: [], providers, unfinished: false },
    }),
    instance: "fixture",
    vendors: [vendor("claude"), vendor("codex")],
    ...more,
  }));
};

const refusedWith = (reason: string) => () => {
  throw typedFailure(balanceApply.id, {
    _tag: "BalanceFailed",
    instance: "fixture",
    reason,
    step: "made up",
  });
};

const question = (container: HTMLElement) => {
  const dialog = container.querySelector('[role="alertdialog"]');
  return `${dialog?.getAttribute("aria-label") ?? ""} ${dialog?.textContent ?? ""}`;
};

test("nothing is sent before the question is answered with yes", async () => {
  const tab = engine();
  const page = await tab.visit();
  await page.press(START);
  assert.match(question(page.container), /^Use these shares for Anthropic\?/u);
  assert.match(
    question(page.container),
    /every lab can move to another account once now, and once more when you stop/u
  );
  await page.press("Cancel");
  await settle();
  assert.deepEqual(sent(tab), []);
  assert.doesNotMatch(page.text(), /In use/u);
});

test("a lab's shares are used, a second lab's beside them, and stopped one by one", async () => {
  const tab = engine();
  const page = await tab.visit();
  // Anthropic and OpenAI have one; the proxy's shares for xAI cannot be written.
  assert.deepEqual(page.locked(START), [false, false]);

  await page.press(START);
  await page.sayYes();
  await settle();
  assert.deepEqual(sent(tab), [
    { inUse: [], instance: "fixture", on: true, provider: "claude" },
  ]);
  assert.match(page.text(), /In use/u);
  assert.equal(page.locked(STOP).length, 1);

  await page.press(START);
  assert.match(question(page.container), /^Use these shares for OpenAI\?/u);
  assert.match(
    question(page.container),
    /The shares for Anthropic stay in use\..*Running conversations stay on their accounts, unless/u
  );
  await page.sayYes();
  await settle();
  assert.deepEqual(sent(tab).at(-1), {
    inUse: ["claude"],
    instance: "fixture",
    on: true,
    provider: "codex",
  });

  await page.press(STOP);
  assert.match(
    question(page.container),
    /had weight 0 gets that back by the time every lab is stopped.*The shares for OpenAI stay in use/u
  );
  await page.sayYes();
  await settle();
  assert.deepEqual(sent(tab).at(-1), {
    inUse: ["claude", "codex"],
    instance: "fixture",
    on: false,
    provider: "claude",
  });

  // The last one gives the routing back, which every lab's conversations notice.
  await page.press(STOP);
  assert.match(
    question(page.container),
    /routing and the weights it had before.*had weight 0 gets that back.*every lab can move to another account once now\./u
  );
});

test("the gateway is told what the question was about, whatever another tab did since", async () => {
  const tab = engine();
  explains(tab, ["codex"]);
  const page = await tab.visit();
  await page.press(START);
  explains(tab, undefined);
  tab.answers(balanceApply, refusedWith("changed_meanwhile"));
  await page.sayYes();
  await settle();
  assert.deepEqual(sent(tab), [
    { inUse: ["codex"], instance: "fixture", on: true, provider: "claude" },
  ]);
  assert.match(
    page.text(),
    /Nothing was changed: somebody switched the shares of a lab meanwhile/u
  );
  assert.deepEqual(page.locked(START), [false, false]);
});

test("a yes while the page is not connected is not sent later", async () => {
  const tab = engine();
  const page = await tab.visit();
  await page.press(START);
  act(() => {
    tab.host.connection("disconnected");
  });
  await page.sayYes();
  await settle();
  act(() => {
    tab.host.connection("connected");
  });
  await settle(60_000);
  assert.deepEqual(sent(tab), []);
});

for (const [reason, said] of [
  [
    "weight_0_on_xai-two",
    /Nothing was changed: xai-two has weight 0 in the proxy/u,
  ],
  [
    "mode_off_for_claude",
    /Nothing was changed: the balancing mode of Anthropic is off/u,
  ],
  [
    "unknown_strategy",
    /Nothing was changed: the proxy’s file names a routing strategy/u,
  ],
  [
    "InstanceUnreachable",
    /did not go through\. These shares are not in use\./u,
  ],
] as const) {
  test(`a switch that failed with ${reason} says what became of the proxy`, async () => {
    const tab = engine();
    tab.answers(balanceApply, refusedWith(reason));
    const page = await tab.visit();
    await page.press(START);
    await page.sayYes();
    await settle();
    assert.match(page.text(), said);
    assert.doesNotMatch(page.text(), /In use/u);
  });
}

for (const [title, after, said] of [
  [
    "changed nothing says that the shares are still in use",
    { notes: [], providers: ["claude"], unfinished: false },
    /did not go through\. These shares are still in use\./u,
  ],
  [
    "was cut says that the gateway goes on with it",
    { notes: [], providers: [], unfinished: true },
    /did not go through\. The gateway puts the proxy back as it was by itself, for every lab/u,
  ],
] as const) {
  test(`a stop that ${title}`, async () => {
    const tab = engine();
    explains(tab, ["claude"]);
    const page = await tab.visit();
    await page.press(STOP);
    explains(tab, undefined, { applying: after });
    tab.answers(balanceApply, refusedWith("InstanceUnreachable"));
    await page.sayYes();
    await settle();
    assert.match(page.text(), said);
  });
}

test("a failure says so when what is in use could not be read after it", async () => {
  const tab = engine();
  const page = await tab.visit();
  await page.press(START);
  tab.answers(balanceExplain, code("TIMEOUT"));
  tab.answers(balanceApply, refusedWith("InstanceUnreachable"));
  await page.sayYes();
  await settle();
  assert.match(page.text(), /could not read what is in use now/u);
});

test("without an answer the page doesn't claim that nothing happened", async () => {
  const tab = engine();
  tab.answers(balanceApply, code("TIMEOUT"));
  const page = await tab.visit();
  await page.press(START);
  await page.sayYes();
  await settle();
  assert.match(
    page.text(),
    /did not answer, so this may still go through\. These shares are not in use/u
  );
});

test("while one lab is switched, neither button can be pressed", async () => {
  const tab = engine();
  tab.answers(balanceApply, waits);
  const page = await tab.visit();
  await page.press(START);
  await page.sayYes();
  await settle();
  assert.deepEqual(page.locked("Switching…"), [true]);
  assert.deepEqual(page.locked(START), [true]);
});

test("the button waits for this visit's answer", async () => {
  const tab = engine();
  const first = await tab.visit();
  first.leave();
  tab.hold([balanceExplain]);
  const back = await tab.visit();
  assert.deepEqual(back.locked(START), [true, true]);
});

test("the button waits while what is in use is read again", async () => {
  const tab = engine();
  const page = await tab.visit();
  tab.hold([balanceExplain]);
  await act(async () => {
    await tab.host.fire(balanceRun.id);
  });
  assert.deepEqual(
    page.locked(START).filter((isLocked) => !isLocked),
    []
  );
});

test("labs switched on whose modes are off are not in use, and both can be stopped", async () => {
  const tab = engine();
  explains(tab, ["claude", "codex"], {
    vendors: [
      vendor("claude", { mode: "off" }),
      vendor("codex", { mode: "off" }),
    ],
  });
  const page = await tab.visit();
  assert.deepEqual(page.locked(START), []);
  assert.deepEqual(page.locked(STOP), [false, false]);
  assert.doesNotMatch(page.text(), /In use/u);
  assert.match(page.text(), /its mode is off\. It is still switched on/u);
  await page.press(STOP);
  assert.match(
    question(page.container),
    /OpenAI stays switched on, with its mode off/u
  );
});

test("shares in use of a lab without accounts can be stopped", async () => {
  const tab = engine();
  explains(tab, ["codex"], { vendors: [vendor("claude")] });
  const page = await tab.visit();
  assert.match(page.text(), /Switched on.*No shares worked out/u);
  assert.doesNotMatch(page.text(), /In use/u);
  assert.deepEqual(page.locked(STOP), [false]);
});

test("a lab whose mode is off offers no shares", async () => {
  const tab = engine();
  explains(tab, undefined, { vendors: [vendor("claude", { mode: "off" })] });
  const page = await tab.visit();
  assert.deepEqual([...page.locked(START), ...page.locked(STOP)], []);
});

test("shares in use can be stopped also when the proxy lists no account at all", async () => {
  const tab = engine();
  explains(tab, ["claude"], { vendors: [] });
  tab.answers(accountsList, () => ({
    accounts: [],
    instance: "fixture",
    observedAt: stamp(),
  }));
  const page = await tab.visit();
  assert.deepEqual(page.locked(STOP), [false]);
});

test("an account set to skip is named in the question", async () => {
  const tab = engine();
  const [account] = vendor("claude").accounts;
  assert.ok(account);
  explains(tab, undefined, {
    vendors: [
      vendor("claude", {
        accounts: [{ ...account, reason: "skipped", share: 0 }],
      }),
    ],
  });
  const page = await tab.visit();
  await page.press(START);
  assert.match(
    question(page.container),
    /claude-one is set to skip: its running conversations go to another account/u
  );
});

test("what was left alone and an unfinished putting back are said", async () => {
  const tab = engine();
  explains(tab, [], {
    applying: {
      notes: ["The weight of claude-one was changed outside the gateway."],
      providers: [],
      unfinished: true,
    },
  });
  const page = await tab.visit();
  assert.match(page.text(), /A switch is not finished/u);
  assert.match(page.text(), /The weight of claude-one was changed outside/u);
});

test("after a failed read the person can have it read again, and the buttons come back", async () => {
  const tab = engine();
  tab.answers(balanceExplain, code("TIMEOUT"));
  const page = await tab.visit();
  assert.deepEqual(page.locked(START), []);
  assert.match(page.text(), /Couldn't read the balancer/u);
  tab.answersAgain([balanceExplain]);
  await page.press("Read again");
  await settle();
  assert.deepEqual(page.locked(START), [false, false]);
  assert.doesNotMatch(page.text(), /Couldn't read the balancer/u);
});

test("a switch nobody answered says that it went through once that is read", async () => {
  const tab = engine();
  explains(tab, undefined);
  const page = await tab.visit();
  await page.press(START);
  tab.answers(balanceApply, code("TIMEOUT"));
  await page.sayYes();
  await settle();
  assert.match(page.text(), /may still go through\. These shares are not in/u);
  explains(tab, ["claude"]);
  await act(async () => {
    await tab.host.fire(balanceRun.id);
  });
  await settle();
  assert.match(page.text(), /but it went through\. These shares are still in/u);
});

test("a failure keeps its words while what is in use is read again", async () => {
  const tab = engine();
  tab.answers(balanceApply, refusedWith("InstanceUnreachable"));
  const page = await tab.visit();
  await page.press(START);
  await page.sayYes();
  await settle();
  tab.hold([balanceExplain]);
  await act(async () => {
    await tab.host.fire(balanceRun.id);
  });
  assert.doesNotMatch(page.text(), /could not read what is in use/u);
});

test("what was left alone at the last stop can be cleared", async () => {
  const tab = engine();
  explains(tab, [], {
    applying: { notes: ["Left alone."], providers: [], unfinished: false },
  });
  const page = await tab.visit();
  assert.match(page.text(), /Left alone\./u);
  explains(tab, undefined);
  await page.press("Clear notes");
  await settle();
  assert.deepEqual(sent(tab), [
    { inUse: [], instance: "fixture", on: false, provider: "claude" },
  ]);
  assert.doesNotMatch(page.text(), /Left alone\./u);
});
