// @vitest-environment happy-dom
// "What it may do" says what ends when a service is unticked, asked for exactly what goes off, and
// Save waits for that answer and no longer.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { accountRemovalCosts, leaveOutServices } from "../../src/contracts.ts";
import { sample } from "../../ui/fixtures/sample.ts";
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { answers } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { dialog, pressInDialog, pressInMenu } from "./one-dialog.ts";

const MAILS = "3 planned mails won't be sent.";
const JOBS = "This also cancels 2 jobs.";
const UNKNOWN = "iii couldn't find out whether something planned goes with it.";

const entry = (
  id: string,
  name: string,
  more: Partial<ServiceEntry> = {}
): ServiceEntry => ({
  accounts: [],
  id,
  name,
  sign_in_url: `https://engine.example.com/connect/start?service=${id}`,
  suite: "google",
  suite_name: "Google",
  takes: "sign_in",
  ...more,
});
const SERVICES = [
  entry("gmail", "Gmail", { asks_before_off: true }),
  entry("google-drive", "Drive"),
  entry("google-tasks", "Tasks"),
  entry("google-cloud", "Projects", {
    apart: { because: "Google Cloud is asked for alone.", with: "google" },
    asks_before_off: true,
    suite: "google-cloud",
    suite_name: "Google Cloud",
  }),
];
const [, main] = sample.accounts;
assert.ok(main);
const ACCOUNTS: readonly Account[] = [
  { ...main, services: ["gmail", "google-drive", "google-tasks"] },
  { ...main, service: "google-cloud", services: ["google-cloud"] },
];

type Asked = typeof accountRemovalCosts.input.Type;
type Costs = typeof accountRemovalCosts.output.Type;

/** The open dialog of an account that has everything on, over a connect that answers `costs`. */
const openUses = async (costs: (asked: Asked) => Costs | Promise<Costs>) => {
  const reply = answers([]);
  const asked: Asked[] = [];
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case accountRemovalCosts.id: {
        const input = Schema.decodeUnknownSync(accountRemovalCosts.input)(
          payload
        );
        asked.push(input);
        return await costs(input);
      }
      case "connect::accounts::list": {
        return { accounts: ACCOUNTS };
      }
      case "connect::clients::list": {
        return { clients: sample.clients.slice(0, 1) };
      }
      case "connect::services::list": {
        return { services: SERVICES };
      }
      case leaveOutServices.id: {
        return ACCOUNTS[0];
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client);
  await pressInMenu(page.press, "ada@example.com at Google", "What it may do");
  return {
    asked,
    /** What was saved: the services left out, each time. */
    saved: () =>
      client.calls.flatMap(({ functionId, payload }) =>
        functionId === leaveOutServices.id
          ? [Schema.decodeUnknownSync(leaveOutServices.input)(payload).left_out]
          : []
      ),
  };
};

const tick = async (name: string) => {
  const label = [...dialog().querySelectorAll("label")].find(
    ({ textContent }) => textContent === name
  );
  const box = dialog().querySelector<HTMLInputElement>(
    `[id="${label?.htmlFor ?? ""}"]`
  );
  assert.ok(box, name);
  await act(async () => {
    box.click();
    await Promise.resolve();
  });
};

const save = () => {
  const found = [...dialog().querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Save"
  );
  assert.ok(found, "Save is there");
  return found;
};
const canSave = async (timeout = 1000) => {
  await vi.waitFor(
    () => {
      assert.equal(save().disabled, false);
    },
    { timeout }
  );
};
const region = () => {
  const found = dialog().querySelector('[aria-live="polite"]');
  assert.ok(found);
  return found;
};

test("unticking a service says what ends with it off, and Save waits for that", async () => {
  const answer = Promise.withResolvers<Costs>();
  const { asked, saved } = await openUses(async () => await answer.promise);
  // The box a screen reader listens to is there before anything is asked.
  const box = region();
  assert.equal(box.textContent, "");
  assert.deepEqual(asked, []);
  await tick("Gmail");
  assert.match(dialog().textContent, /Gmail stops here as soon as you save/u);
  assert.equal(save().disabled, true);
  assert.equal(box.textContent, "Checking what else goes with it.");
  assert.equal(box.className, "sr-only");
  answer.resolve({ complete: true, says: [MAILS] });
  await canSave();
  assert.equal(region() === box, true, "the same box, so it is announced");
  assert.equal(box.textContent, MAILS);
  assert.equal(box.className, "");
  assert.deepEqual(asked, [
    { account: "main", service: "google", turning_off: ["gmail"] },
  ]);
  await pressInDialog("Save");
  await vi.waitFor(() => {
    assert.deepEqual(saved(), [["gmail"]]);
  });
});

test("a service with nothing planned asks nobody and waits for nothing", async () => {
  const { asked } = await openUses(
    async () => await Promise.withResolvers<Costs>().promise
  );
  await tick("Drive");
  assert.equal(save().disabled, false);
  assert.equal(region().textContent, "");
  assert.deepEqual(asked, []);
});

test("an answer to an older choice is never shown, and ticked again there is nothing to say", async () => {
  const waiting = new Map<string, PromiseWithResolvers<Costs>>();
  await openUses(async ({ turning_off: off = [] }) => {
    const answer = Promise.withResolvers<Costs>();
    waiting.set(off.join(" "), answer);
    return await answer.promise;
  });
  const answered = async (off: string, says: string) => {
    await act(async () => {
      const answer = waiting.get(off);
      assert.ok(answer, `asked for ${off}`);
      answer.resolve({ complete: true, says: [says] });
      await Promise.resolve();
    });
  };
  await tick("Gmail");
  await vi.waitFor(() => {
    assert.ok(waiting.has("gmail"));
  });
  await tick("Projects");
  await vi.waitFor(() => {
    assert.ok(waiting.has("gmail google-cloud"));
  });
  // The first answer comes only now, when the choice is another one.
  await answered("gmail", MAILS);
  assert.equal(save().disabled, true);
  assert.equal(region().textContent, "Checking what else goes with it.");
  await answered("gmail google-cloud", JOBS);
  await canSave();
  assert.equal(region().textContent, JOBS);
  await tick("Gmail");
  await tick("Projects");
  assert.equal(region().textContent, "");
});

test("a service kept apart from the account's sign-in is asked about from the same list", async () => {
  const { asked } = await openUses(() => ({ complete: true, says: [JOBS] }));
  await tick("Projects");
  await canSave();
  assert.equal(region().textContent, JOBS);
  assert.deepEqual(asked, [
    { account: "main", service: "google", turning_off: ["google-cloud"] },
  ]);
});

test("without an answer Save works after three seconds, and the dialog says iii couldn't find out", async () => {
  const { saved } = await openUses(
    async () => await Promise.withResolvers<Costs>().promise
  );
  await tick("Gmail");
  const since = performance.now();
  await canSave(4000);
  assert.ok(performance.now() - since < 3500);
  assert.equal(region().textContent, UNKNOWN);
  await pressInDialog("Save");
  await vi.waitFor(() => {
    assert.deepEqual(saved(), [["gmail"]]);
  });
});
