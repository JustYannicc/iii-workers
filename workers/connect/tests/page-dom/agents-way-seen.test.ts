// @vitest-environment happy-dom
// Only the switches back the person has seen leave the account's line.
import assert from "node:assert/strict";

import { test, vi } from "vitest";

import { agentsWaySeen, chooseAgentsWay } from "../../src/contracts.ts";
import { GENERIC } from "../../ui/src/failure-words.ts";
import type { Way } from "./agents-way-world.ts";
import { open, tick } from "./agents-way-world.ts";
import { broadcast, heldNow } from "./named-world.ts";
import { dialogText, pressInDialog } from "./one-dialog.ts";

const ID = "00000000-0000-4000-8000-000000000001";
const FIRST = {
  agents_after_untick: "api",
  what: ["agents_use"],
  at: new Date(2027, 0, 3, 11, 55).toISOString(),
  by: "tab-1234",
  without_tool: "refuse",
} as const;
const LAST = {
  agents_after_untick: "api",
  what: ["agents_use"],
  at: new Date(2027, 0, 4, 14, 5).toISOString(),
  by: "tab-1a2b",
  without_tool: "api",
} as const;
const KEPT: Exclude<Way["agents_way"], "unknown" | undefined> = {
  suite: "google",
  chosen_at: LAST.at,
  account_id: ID,
  agents_after_untick: "api",
  agents_use: "api",
  went_back: [LAST],
  without_tool: "undecided",
};
const WAY = { account_id: ID, agents_tools: { ready: true }, agents_way: KEPT };
const AT = { account: "main", account_id: ID, service: "google" };
const SEEN = { ...AT, at: LAST.at };
const CHOICE = {
  ...AT,
  agents_after_untick: "api",
  agents_use: "tools",
  without_tool: "api",
};
const OK = "Got it";
const AGAIN = "Set it again";
const NORMAL =
  "Agents use this account the normal way again since 4 January, 14:05. It was set from a page of iii's console (tab-1a2b).";
const TOOLS =
  "On 4 January, 14:05, this account was set back to the normal way for agents, from a page of iii's console (tab-1a2b).";

test("the row keeps the full history through a dialog and a reload, covering page names when shared", async () => {
  const page = await open({
    ...WAY,
    agents_way: { ...KEPT, older: 4, went_back: [FIRST, LAST] },
  });
  assert.ok(!dialogText().includes(OK));
  await pressInDialog("Done");
  await page.reload();
  await vi.waitFor(() => {
    assert.ok(page.row().includes(NORMAL));
  });
  assert.ok(!page.row().includes(FIRST.by));
  await page.press("and 5 earlier");
  assert.ok(page.row().includes("3 January, 11:55"));
  assert.ok(page.row().includes(FIRST.by));
  assert.ok(page.row().includes("and 4 more before that"));
  assert.deepEqual(page.writes, []);
  await broadcast();
  assert.doesNotMatch(heldNow(), /tab-1234|tab-1a2b/u);
  await page.press(OK);
  await vi.waitFor(() => {
    assert.ok(!page.row().includes(OK));
  });
  assert.deepEqual(page.writes, [SEEN]);
});

test("the page name is text, cut to 40 characters", async () => {
  const prefix = "<em>text</em>".padEnd(40, "x");
  const page = await open({
    ...WAY,
    agents_way: { ...KEPT, went_back: [{ ...LAST, by: `${prefix}extra` }] },
  });
  await pressInDialog("Done");
  assert.ok(page.row().includes(prefix));
  assert.ok(!page.row().includes(`${prefix}extra`));
});

test.each([undefined, "gone"])(
  "Got it sends the shown time and keeps a newer switch back (%s)",
  async (fail) => {
    const next = {
      ...LAST,
      at: new Date(2027, 0, 5, 9, 20).toISOString(),
      by: "next",
    };
    const page = await open(WAY, {
      afterSeen: { ...WAY, agents_way: { ...KEPT, went_back: [next] } },
      ...(fail !== undefined && { fail }),
    });
    await pressInDialog("Done");
    await page.press(OK);
    await vi.waitFor(() => {
      assert.ok(page.row().includes("5 January, 09:20"));
    });
    assert.deepEqual(page.writes, [SEEN]);
    assert.ok(!page.row().includes(GENERIC));
    assert.ok(page.row().includes(OK));
  }
);

test("Got it says when the account changed and rereads the row", async () => {
  const page = await open(WAY, { fail: "changed" });
  await pressInDialog("Done");
  await page.press(OK);
  await vi.waitFor(() => {
    assert.ok(
      page.row().includes("That name now belongs to a different account.")
    );
    assert.ok(!page.row().includes(OK));
  });
  assert.deepEqual(page.writes, [SEEN]);
});

test("Set it again restores the stricter answer first, then marks the last change seen", async () => {
  const page = await open({
    ...WAY,
    agents_way: { ...KEPT, went_back: [FIRST, LAST] },
  });
  await pressInDialog("Done");
  assert.ok(page.row().includes("and 1 earlier"));
  await page.press(AGAIN);
  await vi.waitFor(() => {
    assert.ok(!page.row().includes(OK));
  });
  assert.deepEqual(page.writes, [{ ...CHOICE, without_tool: "refuse" }, SEEN]);
});

test("Set it again shows outstanding and unknown counts even when Got it fails", async () => {
  const page = await open(WAY, {
    counts: { copies: null, deliveries: 1 },
    fail: agentsWaySeen.id,
  });
  await pressInDialog("Done");
  await page.press(AGAIN);
  await vi.waitFor(() => {
    assert.ok(page.row().includes(GENERIC));
    assert.ok(
      page.row().includes("The normal sign-in is still in 1 other place.")
    );
    assert.ok(
      page
        .row()
        .includes(
          "iii couldn't check whether the normal sign-in is still somewhere else."
        )
    );
    assert.ok(page.row().includes(TOOLS));
  });
});

test.each([chooseAgentsWay.id, agentsWaySeen.id])(
  "a failure at %s keeps the notice and any saved choice",
  async (fail) => {
    const page = await open(WAY, { fail });
    await pressInDialog("Done");
    await page.press(AGAIN);
    const chosen = fail === agentsWaySeen.id;
    await vi.waitFor(() => {
      assert.ok(page.row().includes(GENERIC));
      assert.ok(page.row().includes(chosen ? TOOLS : NORMAL));
    });
    assert.equal(page.row().includes(AGAIN), !chosen);
    assert.ok(page.row().includes(OK));
    assert.deepEqual(page.writes, chosen ? [CHOICE, SEEN] : [CHOICE]);
  }
);

test.each([true, false])(
  "Got it still works without a sign-in, switched off: %s",
  async (off) => {
    const page = await open(
      {
        ...WAY,
        agents_tools: { ready: false },
      },
      { offered: !off, unticked: true }
    );
    assert.ok(!dialogText().includes("Back to normal"));
    await pressInDialog("Done");
    assert.ok(!page.row().includes(AGAIN));
    assert.equal(
      page.row().includes("Sign in for agents again to set it back."),
      !off
    );
    await page.press(OK);
    await vi.waitFor(() => {
      assert.deepEqual(page.writes, [SEEN]);
    });
  }
);

test("choosing tools in the dialog leaves Got it on the row", async () => {
  const page = await open(WAY);
  await tick("Agents use Google's own tools");
  await tick("Use the normal way");
  await pressInDialog("Save");
  await vi.waitFor(() => {
    assert.ok(page.row().includes(TOOLS));
  });
  assert.deepEqual(page.writes, [CHOICE]);
  assert.ok(page.row().includes(OK));
  assert.ok(!page.row().includes(AGAIN));
});

test("one line explains all changes from one page, including unfamiliar names once", async () => {
  const change = {
    ...LAST,
    what: ["without_tool", "agents_after_untick", "new", "later"],
  };
  const page = await open({
    ...WAY,
    agents_way: { ...KEPT, agents_use: "tools", went_back: [change] },
  });
  await pressInDialog("Done");
  const line = page.row();
  assert.ok(
    line.includes(
      "On 4 January, 14:05, agents were allowed to use the normal way where Google has no tool for something."
    )
  );
  assert.ok(
    line.includes(
      "Agents were allowed to go on using this account the normal way while Google's tools are turned off."
    )
  );
  assert.equal(
    line.split("Agents may use the API more than before.").length,
    2
  );
  assert.equal(line.split("4 January, 14:05").length, 2);
  assert.equal(line.split("from a page of iii's console (tab-1a2b)").length, 2);
  assert.ok(!line.includes(AGAIN));
});

test("on tools a present refusal beats the earlier cutoff while the other answer is restored", async () => {
  const change = {
    ...LAST,
    what: ["without_tool"],
    without_tool: "refuse",
    agents_after_untick: "by_date",
  } as const;
  const page = await open({
    ...WAY,
    agents_way: {
      ...KEPT,
      agents_use: "tools",
      agents_after_untick: "refuse",
      went_back: [change],
    },
  });
  await pressInDialog("Done");
  await page.press(AGAIN);
  await vi.waitFor(() => {
    assert.deepEqual(page.writes, [
      { ...CHOICE, agents_after_untick: "refuse", without_tool: "refuse" },
      SEEN,
    ]);
  });
});

test("a looser answer after unticking can be restored without easing the missing-tool answer", async () => {
  const change = {
    ...LAST,
    what: ["agents_after_untick"],
    agents_after_untick: "by_date",
  } as const;
  const page = await open({
    ...WAY,
    agents_way: {
      ...KEPT,
      agents_use: "tools",
      without_tool: "refuse",
      went_back: [change],
    },
  });
  await pressInDialog("Done");
  await page.press(AGAIN);
  await vi.waitFor(() => {
    assert.deepEqual(page.writes, [
      { ...CHOICE, agents_after_untick: "by_date", without_tool: "refuse" },
      SEEN,
    ]);
  });
});

test("on the normal way only earlier answers count, including undecided as the normal way", async () => {
  const change = {
    ...LAST,
    without_tool: "undecided",
    agents_after_untick: "by_date",
  } as const;
  const page = await open({
    ...WAY,
    agents_way: {
      ...KEPT,
      without_tool: "refuse",
      agents_after_untick: "refuse",
      went_back: [change],
    },
  });
  await pressInDialog("Done");
  await page.press(AGAIN);
  await vi.waitFor(() => {
    assert.deepEqual(page.writes, [
      { ...CHOICE, agents_after_untick: "by_date" },
      SEEN,
    ]);
  });
});

test("turning off tools anywhere in the list points to What it may do without changing anything", async () => {
  const off = { ...FIRST, what: ["tools_off"] };
  const page = await open(
    {
      ...WAY,
      agents_way: { ...KEPT, went_back: [off, LAST] },
    },
    { unticked: true }
  );
  await pressInDialog("Done");
  assert.ok(!page.row().includes(AGAIN));
  assert.ok(
    page
      .row()
      .includes("Tick Google's tools there and sign in to turn them on again.")
  );
  await page.press("and 1 earlier");
  assert.ok(
    page
      .row()
      .includes(
        "On 3 January, 11:55, Google's tools were turned off for agents, who go on using this account the normal way."
      )
  );
  await page.press("What it may do");
  assert.ok(dialogText().includes("Google's tools for agents"));
  assert.deepEqual(page.writes, []);
});
