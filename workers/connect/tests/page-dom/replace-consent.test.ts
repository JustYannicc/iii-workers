// @vitest-environment happy-dom
// A key that takes the place of one kept here by somebody else needs connect's consent first. On the
// whole page: a press the person gave up holds nothing up, and each press gets its own consent.
import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { linkNewKey, replaceConsent } from "../../src/contracts.ts";
import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { dialog, dialogIsOpen, pressIn, send, type } from "./flow-dom.ts";

/** What connect answers: a consent's id is a UUID. */
const FIRST = "00000000-0000-4000-8000-000000000001";
const SECOND = "00000000-0000-4000-8000-000000000002";

const kept = (id: string, name: string) => ({
  ...service(id, name, "key"),
  declared: {
    kept_elsewhere: true,
    kind: "key" as const,
    owner: "running" as const,
    readers: "owner" as const,
  },
});

const draw = async () => {
  const asked: PromiseWithResolvers<{ consent: string }>[] = [];
  const sent: (typeof linkNewKey.input.Type)[] = [];
  const reply = answers([]);
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case "connect::services::list": {
        return { services: [kept("alpha", "Alpha"), kept("beta", "Beta")] };
      }
      case "connect::accounts::list": {
        return { accounts: [] };
      }
      case replaceConsent.id: {
        const answer = Promise.withResolvers<{ consent: string }>();
        asked.push(answer);
        return await answer.promise;
      }
      case linkNewKey.id: {
        const given = Schema.decodeUnknownSync(linkNewKey.input)(payload);
        sent.push(given);
        return keyAccount(given.service);
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client);
  return {
    ...page,
    asked,
    /** Pastes a key for a service and presses Replace it, once connect is asked for its consent. */
    replace: async (name: string, key: string) => {
      const before = asked.length;
      await page.press(`Add account for ${name}`);
      const field = dialog().querySelector("input[type=password]");
      assert.ok(field instanceof HTMLInputElement);
      type(field, key);
      await send("Replace it");
      await vi.waitFor(() => {
        assert.equal(asked.length, before + 1);
      });
    },
    sent,
  };
};

const answered = async (what: () => void) => {
  await act(async () => {
    what();
    await Promise.resolve();
  });
};

test("after Cancel the next key goes out with its own consent, though connect never answered the first", async () => {
  const page = await draw();
  await page.replace("Alpha", "first-key");
  await pressIn(dialog(), "Cancel");
  assert.equal(dialogIsOpen(), false);
  await page.replace("Alpha", "second-key");
  await answered(() => {
    page.asked[1]?.resolve({ consent: SECOND });
  });
  await vi.waitFor(() => {
    assert.deepEqual(page.sent, [
      { key: "second-key", replace: SECOND, service: "alpha" },
    ]);
  });
  // Answered late, the one given up sends nothing.
  await answered(() => {
    page.asked[0]?.resolve({ consent: FIRST });
  });
  assert.equal(page.sent.length, 1);
});

test("a consent refused after Cancel says nothing on the row; one still waited for does", async () => {
  const page = await draw();
  await page.replace("Alpha", "first-key");
  await pressIn(dialog(), "Cancel");
  await answered(() => {
    page.asked[0]?.reject(new Error("no"));
  });
  assert.equal(page.container.querySelector("[role=alert]") === null, true);
  await page.replace("Alpha", "second-key");
  await answered(() => {
    page.asked[1]?.reject(new Error("no"));
  });
  await vi.waitFor(() => {
    assert.equal(dialog().querySelector("[role=alert]") === null, false);
  });
  assert.deepEqual(page.sent, []);
});
