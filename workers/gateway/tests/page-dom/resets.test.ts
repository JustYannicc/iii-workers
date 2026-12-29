// @vitest-environment happy-dom
// @vitest-environment-options {"url":"about:blank"}
import assert from "node:assert/strict";

import { Schema } from "effect";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { accountsList } from "../../src/contracts.ts";
import { poolMode } from "../../src/pool-contracts.ts";
import {
  resetsAllow,
  resetsList,
  resetsUsed,
  resetUse,
} from "../../src/resets-contract.ts";
import type { ResetResult } from "../../src/resets-contract.ts";
import { fixtureResets } from "../../ui/fixtures/resets.ts";
import type { ResetScene } from "../../ui/fixtures/resets.ts";
import { SAMPLE_NOW, sampleList } from "../../ui/fixtures/sample.ts";
import { renderModels } from "./models.ts";

const decodeList = Schema.decodeUnknownSync(resetsList.input);
const decodeAllow = Schema.decodeUnknownSync(resetsAllow.input);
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
  given: {
    /** What the read behind the question answers. */
    readonly check?: (
      index: string
    ) => Promise<typeof resetsList.output.Type> | typeof resetsList.output.Type;
    /** The account list as it is after the rows were drawn. */
    readonly now?: typeof sampleList;
    readonly rows?: typeof sampleList;
    readonly use?: () => Promise<ResetResult>;
    /** Runs with each press of the switch. */
    readonly allow?: () => void;
    /** Whether the switch cannot be read. */
    readonly isAway?: () => boolean;
    /** What the gateway used by itself. */
    readonly used?: (typeof resetsUsed.output.Type)["uses"];
  } = {}
) => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(SAMPLE_NOW);
  const resets = fixtureResets(scene);
  let allowed = false;
  const rows = given.rows ?? sampleList;
  const host = fakeConsole(async (id, payload) => {
    switch (id) {
      case poolMode.id: {
        return { mode: "personal" };
      }
      case accountsList.id: {
        return rows;
      }
      case resetsList.id: {
        const { index } = decodeList(payload);
        if (index !== undefined && given.check !== undefined) {
          return await given.check(index);
        }
        return resets.list((given.now ?? rows).accounts, index);
      }
      case resetsUsed.id: {
        if (given.isAway?.() === true) {
          throw new Error("The gateway is away");
        }
        return { instance: "main", on: allowed, uses: given.used ?? [] };
      }
      case resetsAllow.id: {
        allowed = decodeAllow(payload).on;
        given.allow?.();
        return { on: allowed };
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
    /2 resets · each refills the weekly limit · 1 until \d\d\.\d\d\.2026, \d\d:\d\d/u
  );
  assert.match(
    row("claude-work").textContent,
    /1 reset · gives back Fable’s use of the week/u
  );
  assert.match(
    row("codex-main").textContent,
    /OpenAI says: “Reset your current usage limits”/u
  );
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
  const { answer, ask, count, dialog, host } = await show("available");
  await ask("claude-work");
  const question = dialog();
  assert.equal(
    question?.getAttribute("aria-label"),
    "Use a limit reset on claude-work (aaaaaa)?"
  );
  assert.match(
    question.textContent,
    /It refills the weekly limit now\. The week still.*Weekly limit: 12% left now, refills by itself \d\d\.\d\d\.2026, \d\d:\d\d\..*Of the 2, this uses the one that ends first\. Unused, it ends \d\d\.\d\d\.2026, \d\d:\d\d\..*This cannot be undone\. Left of this kind afterwards: 1\..*Read \d\d\.\d\d\.2026/su
  );
  // The figures were read for this question, not taken from the row.
  assert.deepEqual(
    host.calls.findLast(({ functionId }) => functionId === resetsList.id)
      ?.payload,
    { index: "aaaaaa1111111111" }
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
    {
      account: "account-aaaaaa",
      index: "aaaaaa1111111111",
      offer: "week-2",
    }
  );
  const text = row("claude-work").textContent;
  assert.match(text, /Reset used\. New limits read \d\d:\d\d\./u);
  assert.match(text, /100% left/u);
  assert.match(text, /1 reset · refills the weekly limit/u);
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
  assert.match(text, /no answer came\. It may have been used\./u);
  assert.match(text, /until then none can be used/u);
  assert.equal(buttons("claude-work").length, 0);
  assert.equal(count(resetUse.id), 1);
});

test("a gateway that refuses says nothing was sent, and one that does not answer never does", async () => {
  const refused = await show("available", {
    use: async () =>
      await Promise.reject(
        typedFailure(resetUse.id, { _tag: "ResetRefused", reason: "changed" })
      ),
  });
  await refused.press("claude-work");
  assert.match(
    refused.row("claude-work").textContent,
    /Nothing was sent: what is offered has changed/u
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

test("a question left open too long is asked again with new figures instead of being used", async () => {
  const { answer, ask, count, dialog } = await show("available");
  await ask("claude-work");
  const reads = count(resetsList.id);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3 * 60_000);
  });
  await answer("Use the reset");
  assert.equal(count(resetUse.id), 0);
  assert.equal(count(resetsList.id), reads + 1);
  assert.match(
    dialog()?.textContent ?? "",
    /open too long, so this was read again/u
  );
  await answer("Use the reset");
  assert.equal(count(resetUse.id), 1);
});

test("an offer that changed since the row was read is not asked about", async () => {
  const { ask, count, dialog, row } = await show("moved");
  await ask("claude-work");
  assert.equal(dialog(), null);
  assert.equal(count(resetUse.id), 0);
  assert.match(
    row("claude-work").textContent,
    /Nothing was sent: what is offered has changed/u
  );
});

const named = (names: Readonly<Record<string, string>>): typeof sampleList => ({
  ...sampleList,
  accounts: sampleList.accounts.map((account) => {
    const email = names[account.label];
    return email === undefined ? account : { ...account, email };
  }),
});

test("two accounts with one address show their tags, and the question names the one that was pressed", async () => {
  const same = "me@example.com";
  const { answer, ask, container, dialog, host } = await show("available", {
    rows: named({ "claude-spare": same, "claude-work": same }),
  });
  const labels = [...container.querySelectorAll("li[aria-label]")].map((item) =>
    item.getAttribute("aria-label")
  );
  assert.equal(new Set(labels).size, labels.length);
  const pressed = "claude-work (aaaaaa)";
  assert.ok(labels.includes(pressed), labels.join(", "));
  await ask(pressed);
  assert.match(
    dialog()?.textContent ?? "",
    /Claude account me@example\.com · .*claude-work \(aaaaaa\)\./u
  );
  await answer("Use the reset");
  assert.partialDeepStrictEqual(
    host.calls.find(({ functionId }) => functionId === resetUse.id)?.payload,
    { account: "account-aaaaaa", index: "aaaaaa1111111111" }
  );
});

test("a row drawn before its account was replaced asks nothing and reads the accounts again", async () => {
  const { ask, count, dialog, row } = await show("available", {
    now: named({ "claude-work": "someone-else@example.com" }),
  });
  const reads = count(accountsList.id);
  await ask("claude-work");
  assert.equal(dialog(), null);
  assert.equal(count(resetUse.id), 0);
  assert.ok(count(accountsList.id) > reads);
  assert.match(
    row("claude-work").textContent,
    /Nothing was sent: another account is behind this row now/u
  );
});

test("a question that fails never hides an unanswered use, and a new reading clears it", async () => {
  const { ask, container, row } = await show("open", {
    check: (index) => ({
      accounts: [
        { index, provider: "claude", reason: "no_answer", state: "unknown" },
      ],
      instance: "fixture",
      readAt: new Date(SAMPLE_NOW).toISOString(),
    }),
  });
  const warned = /A reset was sent .* and no answer came\./u;
  const problem = /Nothing was sent\. Unknown: no answer from Claude/u;
  assert.match(row("claude-work").textContent, warned);
  await ask("claude-work");
  assert.match(row("claude-work").textContent, warned);
  assert.match(row("claude-work").textContent, problem);
  await click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Read resets again"
    )
  );
  assert.match(row("claude-work").textContent, warned);
  assert.doesNotMatch(row("claude-work").textContent, problem);
});

test("a yes given while the page is away from iii sends nothing, then or later", async () => {
  const { answer, ask, count, host, row } = await show("available");
  await ask("claude-work");
  await act(async () => {
    host.connection("disconnected");
    await vi.advanceTimersByTimeAsync(0);
  });
  await answer("Use the reset");
  assert.match(
    row("claude-work").textContent,
    /Nothing was sent: this page is not connected to iii right now/u
  );
  await act(async () => {
    host.connection("connected");
    await vi.advanceTimersByTimeAsync(5000);
  });
  assert.equal(count(resetUse.id), 0);
});

test("after a lost answer the row still says how the next press failed", async () => {
  let presses = 0;
  const { host, press, row } = await show("open", {
    use: async () => {
      presses += 1;
      return presses === 1
        ? { outcome: "no_answer", provider: "claude" }
        : await Promise.reject(
            presses === 2
              ? typedFailure(resetUse.id, {
                  _tag: "ResetRefused",
                  reason: "changed",
                })
              : new Error("TIMEOUT")
          );
    },
  });
  const text = () => row("claude-work").textContent;
  const warned = /A reset was sent .* and no answer came\./u;
  await press("claude-work");
  assert.match(text(), warned);
  await press("claude-work");
  assert.match(text(), /Nothing was sent: what is offered has changed/u);
  assert.match(text(), warned);
  await press("claude-work");
  assert.match(text(), /The gateway did not answer\. The reset may have been/u);
  await act(async () => {
    host.connection("disconnected");
    await vi.advanceTimersByTimeAsync(0);
  });
  await press("claude-work");
  assert.match(text(), /this page is not connected to iii/u);
  assert.match(text(), warned);
});

test("a question that fails after the resets were read again still says so", async () => {
  const slow = Promise.withResolvers<typeof resetsList.output.Type>();
  const { ask, container, row } = await show("available", {
    check: async () => await slow.promise,
  });
  await ask("claude-work");
  await click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Read resets again"
    )
  );
  await act(async () => {
    slow.reject(new Error("TIMEOUT"));
    await vi.advanceTimersByTimeAsync(0);
  });
  assert.match(
    row("claude-work").textContent,
    /Nothing was sent: the account could not be read just now/u
  );
});

test("what the gateway used by itself stands above the accounts, with how it went and what is left", async () => {
  const none = await show("available");
  assert.equal(
    none.container.querySelector(
      '[aria-label="Saved resets the gateway used"]'
    ),
    null
  );
  const { container } = await show("available", {
    used: [
      {
        at: "2026-03-14T10:00:00.000Z",
        label: "claude-work",
        left: 1,
        outcome: "reset",
      },
      {
        at: "2026-03-12T10:00:00.000Z",
        label: "claude-spare",
        left: 0,
        outcome: "no_answer",
      },
    ],
  });
  const lines = [
    ...container.querySelectorAll(
      '[aria-label="Saved resets the gateway used"] li'
    ),
  ].map((line) => line.textContent);
  assert.equal(lines.length, 2);
  assert.match(
    lines[0] ?? "",
    /^14\.03\.2026, .*used a saved reset for claude-work, which had nothing left\. 1 left\.$/u
  );
  assert.match(
    lines[1] ?? "",
    /for claude-spare, and Claude did not confirm it\. If it was used, 0 left\.$/u
  );
});

test("the switch for using saved resets by itself asks before it goes on, and not before it goes off", async () => {
  const { container, count, dialog } = await show("available");
  const press = async (label: string) => {
    await click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent === label
      )
    );
  };
  assert.match(container.textContent ?? "", /when everything is used up: off/u);
  await press("Switch on");
  assert.match(dialog()?.textContent ?? "", /cannot be taken back/u);
  await press("Cancel");
  assert.equal(count(resetsAllow.id), 0);
  await press("Switch on");
  await press("Switch it on");
  assert.equal(count(resetsAllow.id), 1);
  assert.match(container.textContent ?? "", /when everything is used up: on/u);
  await press("Switch off");
  assert.equal(dialog(), null);
  assert.equal(count(resetsAllow.id), 2);
  assert.match(container.textContent ?? "", /when everything is used up: off/u);
});

test("a switch that could not be read again says so, and can still be switched off", async () => {
  let isAway = false;
  const { container, count } = await show("available", {
    allow: () => {
      isAway = true;
    },
    isAway: () => isAway,
  });
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (each) => each.textContent === label
    );
  await click(button("Switch on"));
  await click(button("Switch it on"));
  assert.match(container.textContent ?? "", /used up: not read just now/u);
  await click(button("Switch off"));
  assert.equal(count(resetsAllow.id), 2);
});

test("a switch that was never read can be switched off, and not on", async () => {
  const { container, count } = await show("available", { isAway: () => true });
  assert.match(container.textContent ?? "", /Couldn’t read whether/u);
  const labels = [...container.querySelectorAll("button")].map(
    ({ textContent }) => textContent
  );
  assert.ok(!labels.includes("Switch on"));
  await click(
    [...container.querySelectorAll("button")].find(
      ({ textContent }) => textContent === "Switch off"
    )
  );
  assert.equal(count(resetsAllow.id), 1);
});
