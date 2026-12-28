// @vitest-environment happy-dom
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { constVoid } from "effect/Function";
import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { stepsWorkersChanged } from "../../src/contracts.ts";
import { connectionsListPhrases } from "../../src/phrases/connections-list.ts";
import { useInstallations } from "../../ui/src/app-settings.ts";
import { catalogue } from "../../ui/src/service-list.ts";
import { Services } from "../../ui/src/services.tsx";
import { answers, listed, vault } from "../service-answers.ts";
import { dialog, dialogNow, pressInDialog } from "./one-dialog.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const Listing = () => {
  const { apps, keeper } = useInstallations();
  const { rows } = catalogue(
    { ...listed, services: [], accounts: [], unserved: [] },
    [],
    apps,
    keeper
  );
  return createElement(Services, {
    rows,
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

const mount = async (
  client: ReturnType<typeof fakeConsole>,
  name = "TypeSafe (Jev)"
) => {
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
      (item) => item.querySelector("h3")?.textContent === name
    );
  return row;
};

const buttonOf = (row: Element | undefined, label: string) => {
  const found = [...(row?.querySelectorAll("button") ?? [])].find(
    (each) => each.getAttribute("aria-label") === label
  );
  assert.ok(found, label);
  return found;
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
    assert.match(row()?.textContent ?? "", /Needs sign-in/u);
    await act(async () => {
      buttonOf(row(), "Sign in again: Account at TypeSafe (Jev)").click();
      await Promise.resolve();
    });
    const link = dialog().querySelector("a")?.getAttribute("href");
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
      assert.match(row()?.textContent ?? "", /Needs sign-in/u);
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
  await vi.waitFor(() => {
    assert.ok(row() === undefined);
  });
  workers.push(app);
  await act(async () => {
    await client.fire(stepsWorkersChanged.id, {});
  });
  // The second change within a second is read when that second is over.
  await vi.waitFor(
    () => {
      assert.match(row()?.textContent ?? "", /Connected/u);
    },
    { timeout: 5000 }
  );
});

test.each([true, false])(
  "one 1Password row through setup, fresh check and refresh (declared status: %s)",
  async (modern) => {
    let ready = false;
    const other = answers([]);
    const client = fakeConsole((id, payload) => {
      const state = ready ? "working" : "needs_attention";
      if (id === "connect::connections::list") {
        return {
          workers: modern
            ? [{ ...vault, status: { state } }]
            : [{ worker: vault.worker, needs: vault.needs }],
        };
      }
      if (id === "connect::keeper::status") {
        return {
          keeper: "server",
          state: "working",
          kept_in_onepassword: 27,
          vault_configuration_id: "sample-backend",
          vault: ready ? { state } : { state, reason: "auth_failed" },
        };
      }
      return other(id, payload);
    });
    const row = await mount(client, "1Password");
    const first = row();
    assert.ok(first);
    assert.equal(first.closest("ul")?.children.length, 1);
    assert.equal(first.querySelectorAll("h3").length, 1);
    assert.match(first.textContent, /Needs sign-in/u);
    assert.equal(first.querySelectorAll("input,textarea,form").length, 0);
    // Nothing of it is done at 1Password itself: its access is set in its settings.
    assert.equal(first.querySelector('a[target="_blank"]'), null);
    await act(async () => {
      buttonOf(first, "Sign in again: Account at 1Password").click();
      await Promise.resolve();
    });
    assert.equal(dialog().querySelectorAll("input,textarea").length, 0);
    const settings = dialog()
      .querySelector('a[href^="#/configuration"]')
      ?.getAttribute("href");
    assert.equal(settings, "#/configuration/workers/sample-backend/vault");
    await act(async () => {
      navigate(settings, "#/");
      await Promise.resolve();
    });
    assert.doesNotMatch(first.textContent, /Connected/u);
    ready = true;
    await pressInDialog("Check again");
    assert.equal(dialogNow(), undefined);
    assert.match(row()?.textContent ?? "", /Connected/u);
    // It takes one, which has the same menu as any other.
    assert.deepEqual(
      [...(row()?.querySelectorAll("button") ?? [])].map((each) => [
        each.getAttribute("aria-label"),
        each.disabled,
      ]),
      [
        ["Add account for 1Password", true],
        ["More for Account at 1Password", false],
      ]
    );
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    assert.match(row()?.textContent ?? "", /Connected/u);
    assert.doesNotMatch(
      row()?.textContent ?? "",
      /Not in use|Where your keys are kept|ACCESS/u
    );
    assert.equal(
      client.calls.filter(
        ({ functionId, payload }) =>
          functionId === "connect::keeper::status" &&
          isDeepStrictEqual(payload, { fresh: true })
      ).length,
      1
    );
    ready = false;
    await act(async () => {
      await client.fire("connect::keeper::on-settings-changed", {});
    });
    await vi.waitFor(() => {
      assert.match(row()?.textContent ?? "", /Needs sign-in/u);
    });
    assert.doesNotMatch(row()?.textContent ?? "", /Connected/u);
  }
);

test("a 1Password server of the person's own that is down is said as theirs, with no link to 1Password", async () => {
  const other = answers([]);
  const said =
    connectionsListPhrases["connections-list.connect_server_unreachable"];
  const client = fakeConsole((id, payload) =>
    id === "connect::connections::list"
      ? {
          workers: [
            {
              ...vault,
              status: { down: "own_server", said, state: "cant_check" },
            },
          ],
        }
      : other(id, payload)
  );
  const row = (await mount(client, "1Password"))();
  assert.ok(row);
  assert.match(row.textContent, /AccountError/u);
  assert.ok(row.textContent.includes(said));
  assert.equal(row.querySelector('a[target="_blank"]'), null);
  assert.doesNotMatch(row.textContent, /sets up access/u);
  assert.match(row.textContent, /Check now$/u);
});

test("Check now on an app with a key of its own reads the list again, without a check of 1Password", async () => {
  let works = false;
  const other = answers([]);
  const client = fakeConsole((id, payload) =>
    id === "connect::connections::list"
      ? {
          workers: [
            {
              needs: [{ key: { setting: "managementKey" } }],
              settings: { configuration_id: "gateway", field: "instances" },
              status: { state: works ? "working" : "cant_check" },
              worker: "gateway",
            },
          ],
        }
      : other(id, payload)
  );
  const row = await mount(client, "Gateway");
  const checks = () =>
    client.calls.filter(
      ({ functionId }) => functionId === "connect::keeper::status"
    ).length;
  const before = checks();
  const press = async () => {
    await act(async () => {
      buttonOf(row(), "Check now: Account at Gateway").click();
      await Promise.resolve();
    });
  };
  await press();
  assert.match(row()?.textContent ?? "", /Error/u);
  assert.doesNotMatch(row()?.textContent ?? "", /The check failed/u);
  works = true;
  await press();
  await vi.waitFor(() => {
    assert.match(row()?.textContent ?? "", /Connected/u);
  });
  assert.equal(checks(), before);
});
