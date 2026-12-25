// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
// Using the proposed shares from the Models page, and stopping: what is asked first, what is sent,
// and what the card says afterwards.
import assert from "node:assert/strict";

import { typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import { balanceApply, balanceExplain } from "../../src/balance-contract.ts";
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
  assert.deepEqual(sent(tab), [{ instance: "fixture", providers: ["claude"] }]);
  assert.match(page.text(), /In use/u);
  assert.equal(page.locked(STOP).length, 1);

  await page.press(START);
  assert.match(question(page.container), /^Use these shares for OpenAI\?/u);
  assert.match(
    question(page.container),
    /The shares for Anthropic stay in use, and running conversations stay/u
  );
  await page.sayYes();
  await settle();
  assert.deepEqual(sent(tab).at(-1), {
    instance: "fixture",
    providers: ["claude", "codex"],
  });

  await page.press(STOP);
  assert.match(question(page.container), /The shares for OpenAI stay in use/u);
  await page.sayYes();
  await settle();
  assert.deepEqual(sent(tab).at(-1), {
    instance: "fixture",
    providers: ["codex"],
  });
});

test("what another tab switched on meanwhile stays on", async () => {
  const tab = engine();
  explains(tab, undefined);
  const page = await tab.visit();
  await page.press(START);
  // Nobody told this page: the question is still open while codex is switched on elsewhere.
  explains(tab, ["codex"]);
  await page.sayYes();
  await settle();
  assert.deepEqual(sent(tab), [
    { instance: "fixture", providers: ["claude", "codex"] },
  ]);
});

test("nothing is sent once the settings name another proxy, or when what is in use is unknown", async () => {
  const tab = engine();
  explains(tab, undefined);
  const page = await tab.visit();
  await page.press(START);
  explains(tab, undefined, { instance: "another" });
  await page.sayYes();
  await settle();
  assert.match(page.text(), /settings now name another proxy/u);

  await settle();
  tab.answers(balanceExplain, code("TIMEOUT"));
  await page.press(START);
  await page.sayYes();
  await settle();
  assert.deepEqual(sent(tab), []);
  assert.match(page.text(), /could not say what is in use now/u);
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
  ["InstanceUnreachable", /did not go through\. The gateway puts back/u],
] as const) {
  test(`a switch that failed with ${reason} says what became of the proxy`, async () => {
    const tab = engine();
    tab.answers(balanceApply, () => {
      throw typedFailure(balanceApply.id, {
        _tag: "BalanceFailed",
        instance: "fixture",
        reason,
        step: "switch the shares on",
      });
    });
    const page = await tab.visit();
    await page.press(START);
    await page.sayYes();
    await settle();
    assert.match(page.text(), said);
    assert.doesNotMatch(page.text(), /In use/u);
  });
}

test("without an answer the page doesn't claim that nothing happened", async () => {
  const tab = engine();
  tab.answers(balanceApply, code("TIMEOUT"));
  const page = await tab.visit();
  await page.press(START);
  await page.sayYes();
  await settle();
  assert.match(page.text(), /did not answer, so this may have gone through/u);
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

test("a lab whose mode is off offers no shares, but those in use can be stopped", async () => {
  const tab = engine();
  explains(tab, ["codex"], {
    vendors: [
      vendor("claude", { mode: "off" }),
      vendor("codex", { mode: "off" }),
    ],
  });
  const page = await tab.visit();
  assert.deepEqual(page.locked(START), []);
  assert.deepEqual(page.locked(STOP), [false]);
});

test("shares in use of a lab without accounts can be stopped", async () => {
  const tab = engine();
  explains(tab, ["codex"], { vendors: [vendor("claude")] });
  const page = await tab.visit();
  assert.match(page.text(), /No shares worked out/u);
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
  assert.match(page.text(), /does not have everything back yet/u);
  assert.match(page.text(), /The weight of claude-one was changed outside/u);
});
