// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { constVoid } from "effect/Function";
import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { stepsWorkersChanged } from "../../src/contracts.ts";
import { useInstallations } from "../../ui/src/app-settings.ts";
import { catalogue } from "../../ui/src/service-list.ts";
import { Services } from "../../ui/src/services.tsx";
import { answers, listed, vault } from "../service-answers.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const Listing = () => {
  const { apps, keeper } = useInstallations();
  const { rows } = catalogue(
    { ...listed, services: [], accounts: [] },
    [],
    apps,
    keeper
  );
  return createElement(Services, {
    rows,
    refused: [],
    render: () => null,
    renderMcp: () => null,
    renderStep: () => null,
    onStart: constVoid,
  });
};

const navigate = (from: string, to: string) => {
  window.dispatchEvent(
    new HashChangeEvent("hashchange", {
      oldURL: new URL(from, window.location.href).href,
      newURL: new URL(to, window.location.href).href,
    })
  );
};

const mount = async (client: ReturnType<typeof fakeConsole>) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  await act(async () => {
    root.render(
      createElement(ConsolePage, {
        host: client,
        children: createElement(Listing),
      })
    );
    await Promise.resolve();
  });
  const row = () =>
    [...container.querySelectorAll("li")].find(
      (item) => item.querySelector("h3")?.textContent === "TypeSafe (Jev)"
    );
  return row;
};

const form = "#/configuration/workers/demo-judge-typesafe";
test.each([
  { visit: 5000, route: "link", destination: null },
  { visit: 40_000, route: "link", destination: null },
  { visit: 5000, route: "sidebar", destination: form },
  { visit: 5000, route: "other field", destination: [form, "model"].join("/") },
])(
  "returning from settings via the $route after $visit ms updates the mounted row once its cached status expires",
  async ({ visit, destination }) => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    let reads = 0;
    let cachedUntil = Date.now() + 30_000;
    const reply = answers([]);
    const client = fakeConsole((id, payload) => {
      if (id !== "connect::connections::list") {
        return reply(id, payload);
      }
      reads += 1;
      const app = {
        worker: "judge-typesafe",
        name: "TypeSafe (Jev)",
        needs: [{ key: { setting: "api_key" } }],
        status: {
          state: Date.now() < cachedUntil ? "needs_attention" : "working",
        },
      };
      const settings = {
        configuration_id: "demo-judge-typesafe",
        field: "api_key",
      };
      // Form discovery can fail during the immediate refresh.
      return { workers: [vault, reads === 2 ? app : { ...app, settings }] };
    });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const row = await mount(client);
    assert.match(row()?.textContent ?? "", /Needs attention/u);
    const link = row()?.querySelector("a")?.getAttribute("href");
    assert.ok(link !== null && link !== undefined);
    const path = destination ?? link;
    if (destination === null) {
      navigate("#/", link);
    } else {
      navigate("#/", "#/configuration");
      navigate("#/configuration", destination);
    }
    await vi.advanceTimersByTimeAsync(visit);
    assert.equal(reads, 1);
    // Another tab started a check just before the save. Its old answer can still be in flight.
    if (visit > 30_000) {
      cachedUntil = Date.now() + 3000 + 30_000;
    }
    await act(async () => {
      navigate(path, "#/");
      await vi.advanceTimersByTimeAsync(100);
    });
    assert.equal(reads, 2);
    assert.deepEqual(
      client.calls.filter(
        ({ functionId }) => functionId === "connect::keeper::status"
      ),
      [{ functionId: "connect::keeper::status", payload: {} }]
    );
    if (visit > 30_000) {
      assert.match(row()?.textContent ?? "", /Needs attention/u);
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(34_000);
    });
    assert.match(row()?.textContent ?? "", /Connected/u);
    assert.equal(reads, 3);
    await act(async () => {
      navigate(
        "#/",
        "#/configuration/workers/demo-judge-typesafe-extra/api_key"
      );
      navigate(
        "#/configuration/workers/demo-judge-typesafe-extra/api_key",
        "#/"
      );
      await vi.advanceTimersByTimeAsync(60_000);
    });
    assert.equal(reads, 4, "other settings trigger only the immediate refresh");
  }
);

test("the mounted list drops a stopped provider and shows it again on restart", async () => {
  const app = {
    worker: "judge-typesafe",
    name: "TypeSafe (Jev)",
    needs: [{ key: { setting: "api_key" } }],
    status: { state: "working" },
  } as const;
  const workers = [vault, app];
  const client = fakeConsole(answers(workers));
  const row = await mount(client);
  assert.match(row()?.textContent ?? "", /Connected/u);
  workers.pop();
  await act(async () => {
    await client.fire(stepsWorkersChanged.id, {});
  });
  assert.ok(row() === undefined);
  workers.push(app);
  await act(async () => {
    await client.fire(stepsWorkersChanged.id, {});
  });
  assert.match(row()?.textContent ?? "", /Connected/u);
});
