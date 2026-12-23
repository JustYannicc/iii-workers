// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
import assert from "node:assert/strict";

import { Schema } from "effect";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { accountsList } from "../../src/contracts.ts";
import { poolMode } from "../../src/pool-contracts.ts";
import { resetsList, resetUse } from "../../src/resets-contract.ts";
import type { ResetResult } from "../../src/resets-contract.ts";
import { fixtureResets } from "../../ui/fixtures/resets.ts";
import type { ResetScene } from "../../ui/fixtures/resets.ts";
import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { renderModels } from "./models.ts";

const decodeUse = Schema.decodeUnknownSync(resetUse.input);

const click = async (button: HTMLButtonElement | undefined) => {
  assert.ok(button);
  await act(async () => {
    button.click();
    await vi.advanceTimersByTimeAsync(0);
  });
};

const show = async (
  scene: ResetScene,
  given: { readonly use?: () => Promise<ResetResult> } = {}
) => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(SAMPLE_NOW);
  const resets = fixtureResets(scene);
  const host = fakeConsole(async (id, payload) => {
    switch (id) {
      case poolMode.id: {
        return { mode: "personal" };
      }
      case accountsList.id: {
        return sampleList;
      }
      case resetsList.id: {
        return resets.list(sampleList.accounts);
      }
      case resetUse.id: {
        const input = decodeUse(payload);
        return given.use === undefined ? resets.use(input) : await given.use();
      }
      default: {
        throw new Error("Other reads offline");
      }
    }
  });
  const container = await renderModels(host);
  const row = (label: string) => {
    const found = container.querySelector(`li[aria-label="${label}"]`);
    assert.ok(found);
    return found;
  };
  const buttons = (label: string) =>
    [...row(label).querySelectorAll("button")].filter(
      (button) => button.textContent === "Use one"
    );
  const dialog = () => container.querySelector('[role="alertdialog"]');
  const answer = async (label: "Cancel" | "Use the reset") => {
    await click(
      [...(dialog()?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent === label
      )
    );
  };
  const ask = async (label: string) => {
    await click(buttons(label)[0]);
  };
  const press = async (label: string) => {
    await ask(label);
    await answer("Use the reset");
  };
  const count = (id: string) =>
    host.calls.filter(({ functionId }) => functionId === id).length;
  return {
    answer,
    ask,
    buttons,
    container,
    count,
    dialog,
    host,
    press,
    row,
  };
};

test("each Claude and Codex account shows its resets, and other accounts show nothing of it", async () => {
  const { buttons, row } = await show("available");
  assert.match(
    row("claude-work").textContent,
    /2 · refills week · 1 until \d\d\.\d\d\.2026, \d\d:\d\d/u
  );
  assert.match(row("claude-work").textContent, /1 · refills Fable/u);
  assert.match(row("codex-main").textContent, /not stated by OpenAI/u);
  assert.equal(buttons("claude-work").length, 2);
  assert.equal(row("xai-key").textContent.includes("Limit resets"), false);
});

test("none and unknown are different answers, and neither has a button", async () => {
  const none = await show("none");
  assert.match(none.row("claude-work").textContent, /Limit resetsNone/u);
  assert.equal(none.buttons("claude-work").length, 0);
  const unknown = await show("unknown");
  assert.match(
    unknown.row("claude-work").textContent,
    /Unknown: Claude did not say/u
  );
  assert.equal(unknown.buttons("claude-work").length, 0);
});

test("nothing is sent without a yes to the question", async () => {
  const { answer, ask, count, dialog } = await show("available");
  await ask("claude-work");
  const question = dialog();
  assert.equal(
    question?.getAttribute("aria-label"),
    "Use a limit reset on claude-work?"
  );
  assert.match(
    question.textContent,
    /It refills the weekly limit now\. This cannot be undone\. Left afterwards: 1\./u
  );
  assert.equal(count(resetUse.id), 0);
  await answer("Cancel");
  assert.equal(dialog(), null);
  assert.equal(count(resetUse.id), 0);
});

test("a yes uses exactly the offered one, once, then shows the new limits and one fewer", async () => {
  const { count, host, press, row } = await show("available");
  assert.match(row("claude-work").textContent, /51% left/u);
  await press("claude-work");
  assert.equal(count(resetUse.id), 1);
  assert.deepEqual(
    host.calls.find(({ functionId }) => functionId === resetUse.id)?.payload,
    { account: "a", index: "aaaaaa1111111111", offer: "week-2" }
  );
  const text = row("claude-work").textContent;
  assert.match(text, /Reset used\. New limits read \d\d:\d\d\./u);
  assert.match(text, /100% left/u);
  assert.match(text, /1 · refills week/u);
});

test("while one is under way no button works, so a second press sends nothing", async () => {
  const slow = Promise.withResolvers<ResetResult>();
  const { ask, buttons, count, dialog, press, row } = await show("available", {
    use: async () => await slow.promise,
  });
  await press("claude-work");
  assert.match(row("claude-work").textContent, /Using one…/u);
  assert.ok(buttons("claude-work").every(({ disabled }) => disabled));
  await ask("claude-work");
  assert.equal(dialog(), null);
  assert.equal(count(resetUse.id), 1);
  await act(async () => {
    slow.resolve({ outcome: "reset", provider: "claude" });
    await vi.advanceTimersByTimeAsync(0);
  });
  assert.ok(buttons("claude-work").every(({ disabled }) => !disabled));
});

test("a lost answer says the reset may have been used and offers no button", async () => {
  const { buttons, count, press, row } = await show("lost");
  await press("claude-work");
  const text = row("claude-work").textContent;
  assert.match(text, /No answer came\. The reset may have been used\./u);
  assert.match(text, /until then none can be used/u);
  assert.equal(buttons("claude-work").length, 0);
  assert.equal(count(resetUse.id), 1);
});

test("a gateway that refuses says nothing was used, and one that does not answer never does", async () => {
  const refused = await show("available", {
    use: async () =>
      await Promise.reject(
        typedFailure(resetUse.id, { _tag: "ResetRefused", reason: "changed" })
      ),
  });
  await refused.press("claude-work");
  assert.match(
    refused.row("claude-work").textContent,
    /Nothing was used: what is offered has changed/u
  );
  const silent = await show("available", {
    use: async () => await Promise.reject(new Error("TIMEOUT")),
  });
  await silent.press("claude-work");
  assert.match(
    silent.row("claude-work").textContent,
    /The gateway did not answer\. The reset may have been used/u
  );
});

test("resets are read when the page opens and when asked, never on the page's minute timer", async () => {
  const { container, count } = await show("available");
  assert.equal(count(resetsList.id), 1);
  const lists = count(accountsList.id);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5 * 60_000);
  });
  assert.ok(count(accountsList.id) > lists);
  assert.equal(count(resetsList.id), 1);
  const again = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Read resets again"
  );
  await click(again);
  assert.equal(count(resetsList.id), 2);
});
