// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { removeAccount } from "../../src/accounts-contract.ts";
import { accountsList } from "../../src/contracts.ts";
import { usageAccounts } from "../../src/history-contract.ts";
import { poolMode } from "../../src/pool-contracts.ts";
import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { stamp } from "../../ui/fixtures/usage-rows.ts";
import { startQuestionText } from "../../ui/src/shares-words.ts";
import { renderModels } from "./models.ts";
import { engine, settle } from "./returning.ts";

const EMAIL = "anna.with.a.long.name@example.com";
const TAG = "claude-work (aaaaaa)";

/** The page with an email on one account. */
const show = async () => {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "performance",
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  vi.setSystemTime(SAMPLE_NOW);
  const rows = {
    ...sampleList,
    accounts: sampleList.accounts.map((account) =>
      account.label === "claude-work" ? { ...account, email: EMAIL } : account
    ),
  };
  const host = fakeConsole((id) => {
    switch (id) {
      case removeAccount.id: {
        return {};
      }
      case poolMode.id: {
        return { mode: "personal" };
      }
      case accountsList.id: {
        return rows;
      }
      default: {
        throw new Error("Other reads offline");
      }
    }
  });
  const container = await renderModels(host);
  const row = container.querySelector(`li[aria-label="${TAG}"]`);
  assert.ok(row);
  const press = async (name: string) => {
    const button = [...row.querySelectorAll("button")].find(
      (one) =>
        one.getAttribute("aria-label") === name || one.textContent === name
    );
    assert.ok(button, name);
    await act(async () => {
      button.click();
      await vi.advanceTimersByTimeAsync(0);
    });
  };
  const inQuestion = (label: string) => {
    const button = [
      ...container.querySelectorAll<HTMLButtonElement>(
        '[role="alertdialog"] button'
      ),
    ].find(({ textContent }) => textContent === label);
    assert.ok(button, label);
    return button;
  };
  return {
    container,
    press,
    removals: () =>
      host.calls.filter(({ functionId }) => functionId === removeAccount.id)
        .length,
    /** Presses a button of the open question and keeps it pressed. */
    hold: (label: string) => {
      inQuestion(label).dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true })
      );
    },
    answer: async (label: string) => {
      const button = inQuestion(label);
      await act(async () => {
        button.click();
        await vi.advanceTimersByTimeAsync(0);
      });
    },
    question: () =>
      container
        .querySelector('[role="alertdialog"]')
        ?.getAttribute("aria-label"),
    row,
  };
};

const later = async (milliseconds: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
};

const onStream = async (live: boolean) => {
  await act(async () => {
    document.documentElement.toggleAttribute("data-broadcast", live);
    await setImmediate();
  });
};
const broadcast = async () => {
  onTestFinished(async () => {
    await onStream(false);
  });
  await onStream(true);
};

test("an email is nowhere in the page until somebody asks for it, and its tag always is", async () => {
  const { container, press, row } = await show();
  assert.doesNotMatch(container.innerHTML, /@example\.com/u);
  assert.ok(row.textContent.includes(TAG));
  await press(`Show email of ${TAG}`);
  assert.ok(row.textContent.includes(EMAIL));
});

test("the question before a removal names the email and the tag", async () => {
  const { press, question } = await show();
  await press("Remove");
  assert.equal(question(), `Remove ${EMAIL}, ${TAG}?`);
});

test("on a shared screen neither the row nor the question shows the email", async () => {
  await broadcast();
  const { container, press, question } = await show();
  await press(`email of ${TAG} hidden in broadcast mode`);
  await press("Remove");
  assert.equal(question(), `Remove ${TAG}?`);
  assert.doesNotMatch(container.innerHTML, /@example\.com/u);
});

test("a question that is open is asked anew without the email once the screen is shared", async () => {
  const { answer, container, press, question, removals } = await show();
  await press("Remove");
  assert.equal(question(), `Remove ${EMAIL}, ${TAG}?`);
  await broadcast();
  assert.equal(question(), `Remove ${TAG}?`);
  assert.doesNotMatch(container.innerHTML, /@example\.com/u);
  // A click that was on its way when the text changed was meant for the one before.
  await later(900);
  await answer("Remove");
  assert.equal(question(), `Remove ${TAG}?`);
  // The second click of a double click neither.
  await later(200);
  await answer("Remove");
  assert.equal(question(), `Remove ${TAG}?`);
  assert.equal(removals(), 0);
  await later(1100);
  await answer("Remove");
  assert.equal(question(), undefined);
  assert.equal(removals(), 1);
});

test("a press that began before the text changed is no yes to the new one, however long it lasts", async () => {
  const { answer, hold, press, question, removals } = await show();
  await press("Remove");
  hold("Remove");
  await broadcast();
  await later(5000);
  await answer("Remove");
  assert.equal(question(), `Remove ${TAG}?`);
  assert.equal(removals(), 0);
  await later(1100);
  hold("Remove");
  await answer("Remove");
  assert.equal(question(), undefined);
  assert.equal(removals(), 1);
});

test("each change of the text starts the wait again", async () => {
  const { answer, press, question, removals } = await show();
  await press("Remove");
  await broadcast();
  await later(900);
  await onStream(false);
  assert.equal(question(), `Remove ${EMAIL}, ${TAG}?`);
  await later(900);
  await answer("Remove");
  assert.equal(question(), `Remove ${EMAIL}, ${TAG}?`);
  assert.equal(removals(), 0);
  await later(1100);
  await answer("Remove");
  assert.equal(removals(), 1);
});

test("a no counts at once, also right after the question was asked anew", async () => {
  const { answer, press, question, removals } = await show();
  await press("Remove");
  await broadcast();
  await answer("Cancel");
  assert.equal(question(), undefined);
  assert.equal(removals(), 0);
});

test("the shares and an open list of the usage are free of emails too", async () => {
  const page = await engine().visit();
  await page.press("Accounts ▸");
  await settle();
  for (const part of [".gateway-ui-balance-row", ".pool-drill-details"]) {
    assert.ok(page.container.querySelector(`${part} [data-private]`), part);
  }
  assert.doesNotMatch(page.container.innerHTML, /@example\.com/u);
});

test("the question before the shares are used names a skipped account by its tag on a shared screen", () => {
  const account = {
    email: EMAIL,
    index: "aaaaaa1111111111",
    label: "claude-work",
    reason: "skipped",
    share: 0,
    usable: false,
    weight: 0,
    why: "",
  } as const;
  const explain = {
    instance: "made-up",
    vendors: [
      {
        accounts: [account],
        even: false,
        kind: "claude",
        mode: "watch",
        trigger: [],
        workedOutAt: "2026-08-01T00:00:00.000Z",
      },
    ],
  } as const;
  const lines = (live: boolean) =>
    startQuestionText("claude", explain, live).lines.join(" ");
  assert.ok(lines(false).includes(`${EMAIL}, ${TAG} is set to skip`));
  assert.ok(lines(true).includes(`${TAG} is set to skip`));
  assert.ok(!lines(true).includes(EMAIL));
});

test("a row of imported usage is told apart by the account's index, never by the import's id", async () => {
  const { answers, visit } = engine();
  const imported = `import:${"a".repeat(64)}`;
  const group = (display: { email?: string; index?: string }) => ({
    accountDisplay: { kind: "current", label: "claude-work", ...display },
    buckets: [],
    key: { account: imported, provider: "claude" },
  });
  answers(usageAccounts, () => ({
    asOf: stamp(0),
    groups: [
      group({ email: EMAIL, index: "aaaaaa1111111111" }),
      group({ email: EMAIL }),
    ],
    next: null,
    timezone: "UTC",
  }));
  const { container, press } = await visit();
  await press("Accounts ▸");
  await settle();
  const names = [...container.querySelectorAll(".pool-drill-name-line")].map(
    ({ textContent }) => textContent
  );
  assert.equal(names.length, 2);
  assert.ok((names[0] ?? "").includes(TAG));
  assert.ok((names[1] ?? "").includes("claude-work"));
  assert.doesNotMatch(names.join(" "), /import/u);
});
