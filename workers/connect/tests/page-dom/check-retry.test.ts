// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { checksFinished } from "../../src/contracts.ts";
import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

test("an accepted key stays connected with a quiet note until the retry finishes", async () => {
  const { key_unchecked: _unchecked, ...accepted } = keyAccount("exa");
  const checked = { ...accepted, checked_at: "2026-02-20T12:00:00" };
  let pending = true;
  const reply = answers([{ worker: "exa", needs: ["account"] }]);
  const client = fakeConsole((id, payload) => {
    if (id === "connect::services::list") {
      return { services: [service("exa", "Exa", "key")] };
    }
    if (id === "connect::accounts::list") {
      return {
        accounts: [pending ? { ...checked, check_pending: true } : checked],
      };
    }
    return reply(id, payload);
  });
  const { container } = await mountConnections(client);
  const note = [...container.querySelectorAll("p")].find((p) =>
    p.textContent.includes("Couldn't check just now")
  );
  assert.ok(note, container.textContent);
  assert.match(note.textContent, /20 February/u);
  assert.ok(note.classList.contains("text-muted-foreground"));
  assert.match(note.closest("li")?.textContent ?? "", /Connected/u);
  assert.doesNotMatch(
    container.textContent,
    /Key saved, not checked|token store/u
  );
  pending = false;
  await act(async () => {
    await client.fire(checksFinished.id, {});
  });
  await vi.waitFor(() => {
    assert.doesNotMatch(container.textContent, /Couldn't check just now/u);
  });
  assert.match(container.textContent, /Connected/u);
});
