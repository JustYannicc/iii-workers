// @vitest-environment happy-dom
// What the person sees, and what Save sends to connect, from the account's own menu.
import assert from "node:assert/strict";

import { test, vi } from "vitest";

import { chooseAgentsWay, leaveOutServices } from "../../src/contracts.ts";
import { GENERIC } from "../../ui/src/failure-words.ts";
import type { Way } from "./agents-way-world.ts";
import { field, open, OWN, SIGN_IN, tick } from "./agents-way-world.ts";
import { broadcast, heldNow } from "./named-world.ts";
import { dialog, dialogText, pressInDialog } from "./one-dialog.ts";

const UNTIL = "2027-01-31T23:00:00.000Z";
const ID = "00000000-0000-4000-8000-000000000001";
const NORMAL: Way = {
  account_id: ID,
  agents_tools: { ready: true, api_until: UNTIL },
};
const KEPT = {
  account_id: ID,
  suite: "google",
  chosen_at: "2027-01-01T12:00:00Z",
  agents_after_untick: "by_date",
  agents_use: "tools",
  without_tool: "refuse",
} as const;
const TOOLS: Way = { ...NORMAL, agents_way: KEPT };
const SWITCH = "Agents use Google's own tools";
const ALLOW = "Use the normal way";
const REFUSE = "Don't do it";

const save = () => {
  const button = [...dialog().querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Save"
  );
  assert.ok(button);
  return button;
};

const AT = { account: "main", service: "google" };
const CHOICE = {
  ...AT,
  account_id: ID,
  agents_after_untick: "by_date",
  agents_use: "tools",
  without_tool: "refuse",
};

test("the switch asks first, Cancel forgets both answers, Save sends just the choice", async () => {
  const page = await open(NORMAL);
  assert.ok(!page.row().includes("Agent tools"));
  assert.equal(field(SWITCH).checked, false);
  assert.ok(!dialogText().includes(ALLOW));
  await tick(SWITCH);
  assert.equal(field(ALLOW).name, field(REFUSE).name);
  assert.equal(field(ALLOW).checked, false);
  assert.equal(field(REFUSE).checked, false);
  assert.equal(save().disabled, true);
  await tick(ALLOW);
  assert.equal(save().disabled, false);
  await pressInDialog("Cancel");
  assert.deepEqual(page.writes, []);
  await page.show();
  assert.equal(field(SWITCH).checked, false);
  await tick(SWITCH);
  await tick(REFUSE);
  await pressInDialog("Save");
  await vi.waitFor(() => {
    assert.ok(page.row().includes("Agent tools"));
  });
  assert.deepEqual(page.writes, [CHOICE]);
});

test("a saved answer can change without changing what happens after unticking", async () => {
  const { writes } = await open({
    ...TOOLS,
    agents_way: { ...KEPT, agents_after_untick: "api" },
  });
  assert.equal(field(REFUSE).checked, true);
  await tick(ALLOW);
  await pressInDialog("Save");
  await vi.waitFor(() => {
    assert.deepEqual(writes, [
      { ...CHOICE, agents_after_untick: "api", without_tool: "api" },
    ]);
  });
});

test("without an id the unavailable choice waits for a fresh list", async () => {
  const page = await open({ agents_way: "unknown" });
  assert.ok(
    dialogText().includes(
      "iii can't read how agents use this account right now. Try again in a moment."
    )
  );
  assert.ok(!dialogText().includes(SWITCH));
  await page.elsewhere({ ...NORMAL, agents_way: "unknown" });
  await vi.waitFor(() => {
    assert.ok(dialogText().includes(SWITCH));
  });
  assert.deepEqual(page.writes, []);
});

test("an unreadable choice starts blank and asks about the tools only once they are chosen", async () => {
  const page = await open({ ...NORMAL, agents_way: "unknown" });
  assert.ok(
    dialogText().includes("iii can't read the earlier choice for agents.")
  );
  assert.equal(
    dialog().querySelectorAll("input[type=radio]:checked").length,
    0
  );
  await tick(SWITCH);
  assert.ok(save().disabled);
  await tick(REFUSE);
  assert.ok(save().disabled);
  await tick("Stop using this account");
  assert.ok(!save().disabled);
  await pressInDialog("Save");
  await vi.waitFor(() => {
    assert.deepEqual(page.writes, [
      { ...CHOICE, agents_after_untick: "refuse" },
    ]);
  });
});

test("without a sign-in an unreadable choice can still be set to the normal way", async () => {
  const page = await open({
    ...NORMAL,
    agents_tools: { ready: false },
    agents_way: "unknown",
  });
  assert.ok(field(SWITCH).disabled);
  await tick("Agents use the normal way");
  // Nothing about the tools is asked for a way that has none.
  assert.equal(dialog().querySelectorAll("fieldset").length, 1);
  await pressInDialog("Save");
  await vi.waitFor(() => {
    assert.deepEqual(page.writes, [
      {
        ...CHOICE,
        agents_after_untick: "by_date",
        agents_use: "api",
        without_tool: "undecided",
      },
    ]);
  });
});

test("no working sign-in still lets the person turn the switch off, never on", async () => {
  const { writes } = await open(
    {
      ...TOOLS,
      agents_way: { ...KEPT, agents_after_untick: "refuse" },
      agents_tools: { ready: false },
    },
    { unticked: true }
  );
  assert.ok(dialogText().includes("Agents can't use this account until"));
  assert.ok(!field(SWITCH).disabled);
  await tick(SWITCH);
  assert.ok(field(SWITCH).disabled);
  assert.ok(dialogText().includes("working sign-in"));
  assert.ok(!dialogText().includes("Agents can't use this account until"));
  await pressInDialog("Save");
  await vi.waitFor(() => {
    assert.deepEqual(writes, [
      { ...CHOICE, agents_after_untick: "refuse", agents_use: "api" },
    ]);
  });
});

const OFF: Way = {
  ...TOOLS,
  agents_tools: { ready: false, switched_off: true },
};
const BACK = "Back to normal";

test("when tools are switched off, only the person can go back and sharing still covers the account", async () => {
  const page = await open(OFF, { offered: false, unticked: true });
  await broadcast();
  assert.doesNotMatch(heldNow(), /ada@example\.com/u);
  assert.ok(
    dialogText().includes(
      "Agents can't use this account right now: Google's own tools are switched off here."
    )
  );
  assert.ok(!dialogText().includes(SWITCH));
  assert.deepEqual(page.writes, []);
  await pressInDialog(BACK);
  await vi.waitFor(() => {
    assert.ok(!page.row().includes("Agent tools"));
    assert.ok(!dialogText().includes(BACK));
    assert.ok(!dialogText().includes("switched off"));
    assert.ok(!dialogText().includes(SWITCH));
  });
  assert.deepEqual(page.writes, [{ ...CHOICE, agents_use: "api" }]);
});

test("a missing way back with tools off gives the usual failure", async () => {
  const page = await open(OFF, {
    fail: "missing",
    offered: false,
    unticked: true,
  });
  await pressInDialog(BACK);
  await vi.waitFor(() => {
    assert.ok(page.row().includes(GENERIC));
    assert.ok(!page.row().includes("has to be restarted"));
    assert.ok(page.row().includes("Agent tools"));
    assert.ok(!page.row().includes("missing handler"));
  });
});

test.each([
  [
    "missing",
    "Part of iii has to be restarted before you can change how agents use this account.",
  ],
  ["changed", "That name now belongs to a different account."],
])(
  "a ready sign-in reports a %s choice and refreshes the row",
  async (fail, words) => {
    const page = await open(NORMAL, { fail });
    await tick(SWITCH);
    await tick(ALLOW);
    await pressInDialog("Save");
    await vi.waitFor(() => {
      assert.ok(page.row().includes(words));
    });
    if (fail === "changed") {
      await page.show();
      assert.ok(!dialogText().includes(SWITCH));
    }
  }
);

test("another account with the same name cannot take over a pending choice", async () => {
  const page = await open(NORMAL);
  await tick(SWITCH);
  await tick(ALLOW);
  await page.elsewhere({
    ...NORMAL,
    account_id: "00000000-0000-4000-8000-000000000002",
  });
  await vi.waitFor(() => {
    assert.ok(dialogText().includes("This account changed"));
  });
  assert.ok(!dialogText().includes(SWITCH));
  assert.deepEqual(page.writes, []);
});

test("a sign-in that is still somewhere else is said under the switch after Save", async () => {
  await open(NORMAL, { counts: { copies: 2, deliveries: null } });
  await tick(SWITCH);
  await tick(REFUSE);
  await pressInDialog("Save");
  await vi.waitFor(() => {
    assert.ok(
      dialogText().includes("The normal sign-in is still in 2 other places.")
    );
    assert.ok(
      dialogText().includes(
        "iii couldn't check whether the normal sign-in is still somewhere else."
      )
    );
    assert.ok(field(SWITCH).checked);
  });
});

test("a sign-in that needs the person locks the switch but has no cutoff", async () => {
  await open({ ...NORMAL, agents_tools: { ready: false } });
  assert.ok(field(SWITCH).disabled);
  assert.ok(dialogText().includes("Sign in again"));
  assert.ok(!dialogText().includes("until you turn"));
});

test("the list decides what the row says, after Save and in another window", async () => {
  const page = await open(NORMAL, { keep: false });
  await tick(SWITCH);
  await tick(REFUSE);
  await pressInDialog("Save");
  await vi.waitFor(() => {
    assert.deepEqual(page.writes, [CHOICE]);
  });
  assert.ok(!page.row().includes("Agent tools"));
  await page.elsewhere(TOOLS);
  await vi.waitFor(() => {
    assert.ok(page.row().includes("Agent tools"));
  });
});

test.each([chooseAgentsWay.id, leaveOutServices.id])(
  "a failure saving both choices at %s stops there and says what happened",
  async (fail) => {
    const page = await open(NORMAL, { fail });
    await tick(SWITCH);
    await tick(REFUSE);
    assert.ok(!dialogText().includes("until you turn"));
    await tick(SIGN_IN);
    assert.ok(dialogText().includes("until you turn"));
    await pressInDialog("Save");
    const first = fail === chooseAgentsWay.id;
    await vi.waitFor(() => {
      assert.ok(page.row().includes(GENERIC));
      assert.equal(
        page.row().includes("The choice for agents was saved."),
        !first
      );
      assert.equal(page.row().includes("Agent tools"), !first);
    });
    assert.deepEqual(
      page.writes,
      first ? [CHOICE] : [CHOICE, { ...AT, left_out: [OWN] }]
    );
  }
);
