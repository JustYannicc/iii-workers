// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { mcpAccountsList, mcpAccountsChanged } from "../../src/contracts.ts";
import type { ManualAccount } from "../../ui/src/mcp-accounts.ts";
import { mountConnections } from "./connections-page.ts";
import {
  buttonIn,
  choose,
  click,
  dialog,
  dialogIsOpen,
  findButton,
  pressIn,
  send,
  type,
} from "./flow-dom.ts";
import {
  ADD,
  BUTTON,
  DISMISS,
  REMOVE,
  address,
  draw,
  host,
  pending,
  proposal,
  row,
  server,
  signIn,
} from "./server-page.ts";
import type { World } from "./server-page.ts";

const ended: ManualAccount = {
  ...pending,
  pending: false,
  actions: ["sign_in"],
  revision: "b".repeat(64),
};
const start = `Sign in at ${host}`;
const connect = `Connect ${host}`;
const dismiss = `Dismiss ${host}`;
const reads = mcpAccountsList.id;
type Page = Awaited<ReturnType<typeof draw>>;

const hold = (world: World) => {
  const read = Promise.withResolvers<null>();
  world.mcpRead = read.promise;
  return async () => {
    await act(async () => {
      read.resolve(null);
      await read.promise;
    });
  };
};

const clock = () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
};
const pastPress = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(550);
  });
};
const refresh = async (page: Page) => {
  const before = page.callsFor(reads).length;
  await act(async () => {
    await page.fire(mcpAccountsChanged.id, {});
  });
  assert.equal(page.callsFor(reads).length, before + 1);
};

test.each(["dismiss", "lost answer"])(
  "both panes keep a proposal locked until a later read after %s",
  async (kind) => {
    const world: World = {
      proposed: [proposal],
      write: () => {
        if (kind === "dismiss") {
          world.proposed = [];
          return { dismissed: true };
        }
        throw new Error("lost");
      },
    };
    const page = await draw(world);
    const other = await mountConnections(page.client);
    clock();
    const release = hold(world);
    await page.press(kind === "dismiss" ? dismiss : connect);
    assert.equal(page.callsFor(reads).length, 2);
    await pastPress();
    for (const pane of [page, other]) {
      assert.equal(pane.button(dismiss).disabled, true);
      assert.equal(pane.button(connect).disabled, true);
    }
    await other.press(dismiss);
    assert.equal(page.callsFor(ADD).length + page.callsFor(DISMISS).length, 1);
    await release();
    if (kind === "dismiss") {
      assert.ok(findButton(page.container, dismiss) === undefined);
    } else {
      assert.equal(other.button(connect).disabled, false);
    }
  }
);

test.each([true, false])(
  "a lost answer after Close is said once (proposal still listed %s)",
  async (listed) => {
    const answer = Promise.withResolvers<unknown>();
    const world: World = {
      proposed: [proposal],
      write: async () => await answer.promise,
    };
    const page = await draw(world);
    clock();
    await page.press(connect);
    await pastPress();
    await pressIn(dialog(), "Close");
    assert.equal(dialogIsOpen(), false);
    if (!listed) {
      world.proposed = [];
    }
    await act(async () => {
      answer.reject(new Error("lost"));
      await Promise.allSettled([answer.promise]);
    });
    // The sentence moves from the row to the button once the next list is in.
    await vi.waitFor(() => {
      assert.equal(findButton(page.container, connect) !== undefined, listed);
    });
    const said = [...page.container.querySelectorAll('[role="alert"]')];
    assert.equal(said.length, 1);
    assert.match(said[0]?.textContent ?? "", /Couldn't tell whether it was/u);
    const group = page.button(BUTTON).closest("fieldset");
    assert.equal(group?.contains(said[0] ?? null), !listed);
    if (!listed) {
      assert.ok(!page.container.textContent.includes(host));
      await pastPress();
      await page.press("Dismiss");
      assert.equal(page.container.querySelector('[role="alert"]'), null);
    }
  }
);

test("a pane joining during a held refresh cannot discard the sign-in", async () => {
  const answer = Promise.withResolvers<unknown>();
  const world: World = { write: async () => await answer.promise };
  const page = await draw(world);
  await page.enter();
  await pressIn(dialog(), "Close");
  world.manual = [pending];
  const release = hold(world);
  await act(async () => {
    answer.resolve(signIn);
    await answer.promise;
  });
  assert.equal(page.callsFor(reads).length, 2);
  const other = await mountConnections(page.client);
  assert.ok(findButton(other.container, start) === undefined);
  await release();
  for (const pane of [page, other]) {
    assert.equal(pane.button(start).disabled, false);
  }
});

const signed = async () => {
  const world: World = {
    write: () => {
      world.manual = [pending];
      return signIn;
    },
  };
  const page = await draw(world);
  await page.enter();
  buttonIn(dialog(), start);
  return { world, page };
};

test.each([
  ["expired", [ended]],
  ["removed", []],
  [
    "replaced",
    [
      {
        ...pending,
        revision: "c".repeat(64),
        pending_until: "2099-12-01T01:00:00.000Z",
      },
    ],
  ],
] as const)(
  "a sign-in loses its link after the tab opens when %s",
  async (_kind, manual) => {
    const { world, page } = await signed();
    const other = await mountConnections(page.client);
    await other.press(start);
    buttonIn(dialog(), "Open again");
    world.manual = manual;
    await refresh(page);
    assert.ok(findButton(dialog(), "Open again") === undefined);
    assert.ok(findButton(page.container, "Open again") === undefined);
    assert.equal(other.tabs.length, 1);
  }
);

test("a sign-in expiring before the first press cannot open a tab", async () => {
  const { world, page } = await signed();
  world.manual = [ended];
  await refresh(page);
  assert.ok(findButton(dialog(), start) === undefined);
  assert.equal(page.tabs.length, 0);
});

test.each(["no reply", "refusal"])(
  "closing a slow form keeps a safe dismissible notice on %s",
  async (kind) => {
    const answer = Promise.withResolvers<unknown>();
    const page = await draw({ write: async () => await answer.promise });
    await page.enter();
    await pressIn(dialog(), "Close");
    await act(async () => {
      answer.reject(
        kind === "no reply"
          ? new Error("private details")
          : typedFailure(ADD, {
              _tag: "McpServerRefused",
              code: "not_added",
              reason: "private details",
            })
      );
      await Promise.allSettled([answer.promise]);
    });
    assert.equal(page.callsFor(ADD).length, 1);
    assert.equal(page.callsFor(reads).length, 2);
    const alert = page.container.querySelector("[role=alert]");
    assert.ok(alert);
    assert.match(
      alert.textContent,
      kind === "no reply"
        ? /Couldn't tell whether it was added/u
        : /It wasn't added/u
    );
    assert.doesNotMatch(
      page.container.textContent,
      /mcp.example.com|private details/u
    );
    await page.press("Dismiss");
    assert.equal(alert.isConnected, false);
  }
);

test("both panes keep the same rows across a failed read, a late mount and recovery", async () => {
  const world: World = { proposed: [proposal], manual: [row] };
  const page = await draw(world);
  world.unavailable = true;
  await refresh(page);
  const other = await mountConnections(page.client);
  for (const pane of [page, other]) {
    assert.match(pane.container.textContent, /example-com-1/u);
    assert.equal(pane.button(connect).disabled, true);
  }
  world.unavailable = false;
  world.manual = [];
  await other.press("Check MCP accounts");
  for (const pane of [page, other]) {
    assert.doesNotMatch(pane.container.textContent, /example-com-1/u);
    assert.equal(pane.button(connect).disabled, false);
  }
});

test.each(["proved", "refused", "unpaid", "unreachable"] as const)(
  "the dialog and the row agree on proof %s",
  async (proof) => {
    const { world, page } = await signed();
    await pressIn(dialog(), start);
    world.manual = [{ ...row, proof, revision: ended.revision }];
    await refresh(page);
    if (proof === "refused" || proof === "unpaid") {
      assert.match(dialog().textContent, /refuses this account/u);
      assert.doesNotMatch(dialog().textContent, /Checking/u);
    } else {
      assert.match(
        dialog().textContent,
        proof === "proved" ? /Connected/u : /Checking/u
      );
    }
  }
);

test("Done restores focus in the same pane after the last proposal goes", async () => {
  const world: World = {
    proposed: [proposal],
    write: () => {
      world.proposed = [];
      world.manual = [row];
      return { next: "none", server };
    },
  };
  const page = await draw(world);
  const opener = page.button(connect);
  act(() => {
    opener.focus();
  });
  clock();
  await click(opener);
  await pastPress();
  assert.equal(opener.isConnected, false);
  await pressIn(dialog(), "Done");
  await pastPress();
  assert.equal(dialogIsOpen(), false);
  assert.ok(page.container.contains(document.activeElement));
});

test.each(["Close", "Escape"])(
  "%s while adding returns focus to a surviving target",
  async (key) => {
    const answer = Promise.withResolvers<unknown>();
    const page = await draw({ write: async () => await answer.promise });
    act(() => {
      page.button(BUTTON).focus();
    });
    await page.enter();
    await (key === "Escape"
      ? act(async () => {
          buttonIn(dialog(), "Close").dispatchEvent(
            new KeyboardEvent("keydown", { bubbles: true, key })
          );
          await Promise.resolve();
        })
      : pressIn(dialog(), "Close"));
    await vi.waitFor(() => {
      assert.equal(dialogIsOpen(), false);
    });
    assert.ok(page.container.contains(document.activeElement));
    assert.equal(document.activeElement?.matches(":disabled"), false);
    await act(async () => {
      answer.resolve({ next: "none", server });
      await answer.promise;
    });
  }
);

test.each(["moved", "replaced"])(
  "Remove errors stay dismissible outside a %s row",
  async (kind) => {
    const world: World = {
      manual: [row],
      write: () => {
        const { added_here: _added, ...other } = row;
        world.manual = [
          kind === "moved" ? ended : { ...other, revision: ended.revision },
        ];
        throw typedFailure(REMOVE, {
          _tag: "McpServerRefused",
          code: "changed",
          reason: "private details",
        });
      },
    };
    const page = await draw(world);
    const tab = [
      ...page.container.querySelectorAll<HTMLElement>("[role=tab]"),
    ].find((each) => each.textContent.startsWith("Connected"));
    assert.ok(tab);
    await click(tab);
    const release = hold(world);
    await choose(page.container, server, "Remove");
    await pressIn(dialog(), "Remove");
    assert.equal(page.callsFor(REMOVE).length, 1);
    assert.equal(page.callsFor(reads).length, 2);
    assert.match(
      page.container.querySelector("section [role=alert]")?.textContent ?? "",
      /changed/u
    );
    await release();
    assert.equal(
      page.container.querySelectorAll("[role=tabpanel] [role=alert]").length,
      0,
      page.container.textContent
    );
    assert.equal(page.container.querySelectorAll("[role=alert]").length, 1);
    assert.match(
      page.container.querySelector("[role=alert]")?.textContent ?? "",
      /changed/u
    );
    await page.press(`Dismiss error for ${server}`);
    assert.equal(page.container.querySelectorAll("[role=alert]").length, 0);
  }
);

test("an address over the limit stays intact and never goes out", async () => {
  const page = await draw();
  await page.press(BUTTON);
  const field = dialog().querySelector("input");
  assert.ok(field);
  const long = address.padEnd(2049, "x");
  type(field, long);
  await send("Connect");
  assert.equal(field.value, long);
  assert.equal(page.callsFor(ADD).length, 0);
  assert.match(dialog().textContent, /2,048 characters/u);
  assert.doesNotMatch(dialog().textContent, /whether it was added/u);
});
