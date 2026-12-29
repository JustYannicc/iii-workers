// @vitest-environment happy-dom
// The sign-in of the person's own browser at a service whose own worker signs it in (such as a chat
// network): handed over from its open tab, and asked about on the row for as long as it takes.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import type { StepRow } from "../../ui/src/steps.ts";
import { answers } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import {
  buttonIn,
  dialog,
  dialogIsOpen,
  fix,
  pressIn,
  send,
} from "./flow-dom.ts";
import { broadcast, heldNow } from "./named-world.ts";

const STEP = "connect::steps::step";
const BRING = "connect::steps::bring";
const CONFIRM = "connect::steps::confirm";
const DROP = "connect::steps::drop-brought";
const VALUE = "marked-session-value";
const COPIED = `curl 'https://chat.example.com/' -b 'sid=${VALUE}'`;
const OFFER = "Use the sign-in from your own browser";
const NO_ALSO =
  "If you say no, that account is also signed out of Chat in the browser it came from.";

const CHAT: StepRow = {
  accounts: [],
  accounts_kept: "several",
  id: "chat",
  name: "Chat",
  own_hosts: ["chat.example.com"],
  reach: "running",
  worker: "chat-bridge",
};

const show = async (
  waits = false,
  /** What its worker's answer to a hand-over waits for. */
  held: Promise<unknown> = Promise.resolve(),
  accounts: StepRow["accounts"] = [],
  /** Who the network says it is. */
  name = "@ada"
) => {
  const reply = answers([]);
  const now = { answered: false, brought: waits };
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case "connect::services::list": {
        return { services: [] };
      }
      case "connect::accounts::list": {
        return { accounts: [] };
      }
      case "connect::steps::list": {
        const unconfirmed = [{ account: "main", name, sign_in: "brought-1" }];
        return {
          services: [
            now.brought && !now.answered
              ? { ...CHAT, accounts, unconfirmed }
              : { ...CHAT, accounts },
          ],
        };
      }
      case STEP: {
        return now.brought
          ? { account: "main", whose: { name } }
          : {
              account: "main",
              browser: { tab: "tab-1" },
              sign_in_id: "sign-in-1",
            };
      }
      case BRING: {
        await held;
        now.brought = true;
        return { brought: true, mark: "mark-1" };
      }
      case CONFIRM: {
        now.answered = true;
        return { over: true };
      }
      case DROP: {
        return { dropped: true };
      }
      case "connect::steps::cancel": {
        return { cancelled: true };
      }
      default: {
        return await reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client, { panels: true });
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.ok(page.container.textContent.includes("Chat"));
  });
  const calls = (id: string) =>
    client.calls.flatMap(({ functionId, payload }) =>
      functionId === id ? [payload] : []
    );
  return { ...page, calls };
};

const settles = async (done: () => void) => {
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    done();
  });
};

const ANOTHER =
  "If this is a different Chat account from the one connected here, iii refuses it and Chat signs it out in your browser too.";

test("for an account that is there, what another one's sign-in does is said before the press", async () => {
  const { calls, container } = await show(false, undefined, [
    { account: "main", name: "@ada", status: "needs_sign_in" },
  ]);
  await fix(container, "@ada", "Sign in again");
  await settles(() => {
    buttonIn(container, OFFER);
  });
  await pressIn(container, OFFER);
  assert.ok(dialog().textContent.includes(ANOTHER));
  assert.deepEqual(calls(BRING), []);
});

test("for a new account there is no other to mistake it for", async () => {
  const { container } = await show();
  await pressIn(container, "Add account for Chat");
  await settles(() => {
    buttonIn(container, OFFER);
  });
  await pressIn(container, OFFER);
  assert.ok(dialog().textContent.includes("Copied as cURL"));
  assert.equal(dialog().textContent.includes("different Chat account"), false);
});

const handOver = async (container: ParentNode) => {
  await pressIn(container, "Add account for Chat");
  await settles(() => {
    buttonIn(container, OFFER);
  });
  await pressIn(container, OFFER);
  const field = dialog().querySelector<HTMLInputElement>(
    "input[type=password]"
  );
  assert.ok(field);
  field.value = COPIED;
  await send("Use this sign-in");
};

test("one that its worker has only after the dialog was closed is dropped there, and nothing starts", async () => {
  const held = Promise.withResolvers<boolean>();
  const { calls, container } = await show(false, held.promise);
  await handOver(container);
  const started = calls(STEP).length;
  await pressIn(dialog(), "Cancel");
  held.resolve(true);
  await settles(() => {
    assert.deepEqual(calls(DROP), [{ mark: "mark-1", service: "chat" }]);
  });
  assert.equal(calls(STEP).length, started, "no sign-in uses it");
});

test("it is handed over from the open tab, and its row asks whose account it is", async () => {
  const { calls, container } = await show();
  await handOver(container);
  await settles(() => {
    assert.ok(container.textContent.includes("Is that you?"));
  });
  assert.ok(container.textContent.includes("@ada"));
  assert.ok(container.textContent.includes(NO_ALSO), "said before the press");
  assert.equal(dialogIsOpen(), false);
  assert.equal(calls(BRING).length, 1);
  assert.deepEqual(calls(CONFIRM), []);
  assert.deepEqual(calls(DROP), []);
  assert.ok(!document.documentElement.outerHTML.includes(VALUE));
});

for (const [press, yes] of [
  ["Yes, that's my account", true],
  ["No", false],
] as const) {
  test(`after a reload the question is there again, and ${press} answers it once`, async () => {
    const { calls, container } = await show(true);
    await settles(() => {
      buttonIn(container, press);
    });
    await pressIn(container, press);
    await settles(() => {
      assert.equal(container.textContent.includes("Is that you?"), false);
    });
    assert.deepEqual(calls(CONFIRM), [
      { account: "main", service: "chat", sign_in: "brought-1", yes },
    ]);
  });
}

test("the question on the row names a phone number, and on a shared screen covers it", async () => {
  const { container } = await show(true, undefined, [], "+41 79 000 00 03");
  await settles(() => {
    assert.ok(container.textContent.includes("+41 79 000 00 03"));
  });
  await broadcast();
  assert.doesNotMatch(heldNow(), /79 000|79-000/u);
  buttonIn(container, "name hidden in broadcast mode");
});
