// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import type { mcpClientsShown } from "../../src/contracts.ts";
import { McpClientsView } from "../../ui/src/mcp-clients-view.tsx";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type Shown = typeof mcpClientsShown.output.Type;
const clients = [{ id: "laptop", label: "Laptop" }];
const configured = {
  state: "configured",
  auth: "bearer",
  url: "https://example.org/tools/mcp",
} as const satisfies Shown["endpoint"];

const draw = async (shown: Shown | Pick<Shown, "clients">) => {
  const client = fakeConsole((id) => {
    switch (id) {
      case "connect::mcp-clients::shown": {
        return shown;
      }
      case "connect::mcp-clients::revoke": {
        return { revoked: true };
      }
      case "connect::mcp-clients::create": {
        return { id: "desktop", label: "Desktop" };
      }
      default: {
        throw new Error(id);
      }
    }
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const asked: string[] = [];
  await act(async () => {
    root.render(
      createElement(ConsolePage, {
        host: client,
        children: createElement(McpClientsView, {
          confirm: async ({ title }) => {
            asked.push(title);
            return await Promise.resolve(true);
          },
        }),
      })
    );
    await Promise.resolve();
  });
  return { container, client, asked };
};

const read = { functionId: "connect::mcp-clients::shown", payload: {} };

test.each([
  { shown: { clients }, message: /can’t tell whether/u },
  {
    shown: { clients, endpoint: { state: "not_configured" } } as const,
    message: /No external address is configured on this server\./u,
  },
  { shown: { clients, endpoint: configured }, message: /not checked yet/u },
])(
  "existing keys can be revoked when the page says $message",
  async ({ shown, message }) => {
    const { container, client, asked } = await draw(shown);
    assert.match(container.textContent, message);
    if (!("endpoint" in shown) || shown.endpoint !== configured) {
      assert.equal(container.querySelector("form, input, code"), null);
      assert.doesNotMatch(container.textContent, /Create key/u);
    }
    assert.deepEqual(client.calls, [read]);
    const revoke = container.querySelector<HTMLButtonElement>(
      '[aria-label="Revoke Laptop"]'
    );
    assert.ok(revoke);
    await act(async () => {
      revoke.click();
      await Promise.resolve();
    });
    assert.deepEqual(asked, ["Revoke Laptop?"]);
    assert.deepEqual(client.calls, [
      read,
      { functionId: "connect::mcp-clients::revoke", payload: { id: "laptop" } },
    ]);
    assert.match(container.textContent, /Laptop's key is revoked/u);
  }
);

test("the address and scope appear before a person deliberately creates a key", async () => {
  const { container, client } = await draw({
    clients: [],
    endpoint: configured,
  });
  assert.equal(container.querySelector("code")?.textContent, configured.url);
  assert.match(container.textContent, /MCP settings/u);
  assert.match(container.textContent, /Bearer authentication/u);
  const form = container.querySelector("form");
  assert.ok(form);
  assert.match(form.textContent, /not checked yet/u);
  assert.match(form.textContent, /read-only tools/u);
  assert.match(
    form.textContent,
    /anything your connected accounts can read, including sensitive data/u
  );
  assert.match(
    form.textContent,
    /Calls that need approval are refused\. No other tool can approve them/u
  );
  const submit = form.querySelector("button");
  const input = form.querySelector("input");
  assert.ok(submit && input);
  act(() => {
    submit.click();
  });
  assert.equal(input.getAttribute("aria-invalid"), "true");
  act(() => {
    const native:
      | { readonly set?: (this: HTMLInputElement, next: string) => void }
      | undefined = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    );
    assert.ok(native?.set);
    native.set.call(input, " Desktop ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.deepEqual(client.calls, [read]);
  await act(async () => {
    submit.click();
    await Promise.resolve();
  });
  assert.deepEqual(client.calls, [
    read,
    {
      functionId: "connect::mcp-clients::create",
      payload: { label: "Desktop" },
    },
  ]);
  assert.match(container.textContent, /Created a key for Desktop/u);
  assert.match(
    container.textContent,
    /The server keeps it with your other secrets/u
  );
  assert.match(container.textContent, /This page can’t show the key/u);
  assert.equal(input.value, "");
});
