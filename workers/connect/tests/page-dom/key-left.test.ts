// @vitest-environment happy-dom
// After Remove on a key's account the page shows, to everybody and not as a failure, that the key
// is still there, until the next thing the person does.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

const press = async (named: RegExp) => {
  const found = [
    ...document.querySelectorAll<HTMLElement>("button, [role=menuitem]"),
  ].find((each) =>
    named.test(each.getAttribute("aria-label") ?? each.textContent)
  );
  assert.ok(found, `${String(named)}: ${document.body.textContent}`);
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
};

/** Remove in the menu of the key's account, and the yes to it. */
const remove = async () => {
  await press(/^More for Account at Exa$/u);
  await press(/^Remove$/u);
  await press(/^Remove$/u);
};

test("a key that stays after Remove is said on the page, quietly, until the next action", async () => {
  let key = "kept";
  // Each time it is removed, another key is connected under its name.
  let removals = 0;
  const reply = answers([{ worker: "exa", needs: ["account"] }]);
  const client = fakeConsole((id, payload) => {
    if (id === "connect::services::list") {
      return { services: [service("exa", "Exa", "key")] };
    }
    if (id === "connect::accounts::list") {
      return {
        accounts: [
          {
            ...keyAccount("exa"),
            connected_at: `2026-01-0${removals + 1}T00:00:00Z`,
          },
        ],
      };
    }
    if (id === "connect::accounts::remove") {
      removals += 1;
      return { account: "main", key, service: "exa" };
    }
    return reply(id, payload);
  });
  const { container } = await mountConnections(client);
  const note = () => container.querySelector("[role=note]");
  assert.equal(note(), null);
  await remove();
  await vi.waitFor(() => {
    assert.match(
      note()?.textContent ?? "",
      /The Exa account is removed\. Its key may still be on this server/u
    );
  });
  assert.equal(container.querySelector("[role=alert]"), null);
  key = "deleted";
  await vi.waitFor(() => {
    assert.doesNotMatch(container.textContent, /Removing…/u);
  });
  await remove();
  await vi.waitFor(() => {
    assert.equal(note(), null);
  });
});
