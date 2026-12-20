// @vitest-environment happy-dom
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import {
  RefusedRegistration,
  refusedUnder,
} from "../../ui/src/refused-registration.tsx";
import { shown, snapshot } from "../../ui/src/state.ts";
import { countsOf, servicesLine, tabsOf } from "../../ui/src/tally.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test("a refused service appears in All and Needs attention with the reason and no action", async () => {
  const row = {
    count: 1,
    last_at: new Date(0).toISOString(),
    said: "an address it names is not an HTTPS address",
    said_id: "services.unsafe-address",
    service: "notes-feed",
    worker: "notes",
  };
  const list = document.createElement("ul");
  const root = createRoot(list);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  const client = fakeConsole((id) => {
    if (id === "connect::services::list") {
      return { refused_registrations: [row], services: [] };
    }
    return id === "connect::clients::list" ? { clients: [] } : { accounts: [] };
  });
  const registry = client.registry();
  const unmount = registry.mount(shown);
  onTestFinished(unmount);
  await Effect.runPromise(AtomRegistry.getResult(registry, snapshot));
  const rows = registry.get(shown).data?.refused_registrations;
  assert.deepEqual(rows, [row]);
  const counts = countsOf(tabsOf([]), rows.length);
  assert.deepEqual(counts, {
    all: 0,
    attention: 1,
    available: 0,
    connected: 0,
  });
  assert.equal(servicesLine(counts), "1 needs attention.");
  for (const tab of ["all", "attention", "connected", "available"] as const) {
    act(() => {
      root.render(
        refusedUnder(rows, tab).map((entry) =>
          createElement(RefusedRegistration, { key: entry.worker, row: entry })
        )
      );
    });
    if (tab === "connected" || tab === "available") {
      assert.equal(list.children.length, 0);
    } else {
      assert.equal(
        list.querySelector("li")?.textContent,
        "notes tried to add notes-feed and Connect couldn't accept it: an address it names is not an HTTPS address"
      );
      assert.equal(list.querySelector("button, a, input"), null);
    }
  }
});

test("an invalid service id uses the page's own words for the phrase", () => {
  const list = document.createElement("ul");
  const root = createRoot(list);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  act(() => {
    root.render(
      createElement(RefusedRegistration, {
        row: {
          count: 1,
          last_at: new Date(0).toISOString(),
          said: "the registration sentence",
          said_id: "services.bad-id",
          worker: "notes",
        },
      })
    );
  });
  assert.equal(
    list.textContent,
    "notes tried to add a service and Connect couldn't accept it: The service id must start with a lowercase letter or digit and use up to 32 lowercase letters, digits or dashes."
  );
});
