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

const NEW_KEY = "https://connect.example.org/connect/agents/new";

const draw = async (
  shown: Pick<Shown, "clients" | "withdrawn"> & {
    readonly create?: Shown["create"];
    // A server newer than the page may answer a state the page does not know.
    readonly endpoint?: Shown["endpoint"] | { readonly state: string };
  }
) => {
  const client = fakeConsole((id) => {
    switch (id) {
      case "connect::mcp-clients::shown": {
        return shown;
      }
      case "connect::mcp-clients::revoke": {
        return { revoked: true };
      }
      case "connect::mcp-clients::make-own": {
        return { made: true };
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
  const words: string[] = [];
  await act(async () => {
    root.render(
      createElement(ConsolePage, {
        host: client,
        children: createElement(McpClientsView, {
          confirm: async ({ description, title }) => {
            asked.push(title);
            words.push(JSON.stringify(description));
            return await Promise.resolve(true);
          },
        }),
      })
    );
    await Promise.resolve();
  });
  return { container, client, asked, words };
};

const read = { functionId: "connect::mcp-clients::shown", payload: {} };

test.each([
  { shown: { clients }, message: /can’t tell whether/u },
  {
    shown: { clients, endpoint: { state: "not_configured" } } as const,
    message: /No external address is configured on this server\./u,
  },
  {
    shown: {
      clients,
      create: { state: "open", url: NEW_KEY },
      endpoint: configured,
    } as const,
    message: /not checked yet/u,
  },
])(
  "existing keys can be revoked when the page says $message",
  async ({ shown, message }) => {
    const { container, client, asked } = await draw(shown);
    assert.match(container.textContent, message);
    if (!("endpoint" in shown) || shown.endpoint !== configured) {
      assert.equal(container.querySelector("a, code"), null);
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

test("the address and scope appear beside a link to connect's own page, and this page makes no key", async () => {
  const { container, client } = await draw({
    clients: [],
    create: { state: "open", url: NEW_KEY },
    endpoint: configured,
  });
  assert.equal(container.querySelector("code")?.textContent, configured.url);
  assert.match(container.textContent, /not checked yet/u);
  assert.match(
    container.textContent,
    /anything your connected accounts can read, including sensitive data/u
  );
  assert.match(container.textContent, /shows it once/u);
  const link = container.querySelector("a");
  assert.equal(link?.getAttribute("href"), NEW_KEY);
  assert.equal(link?.getAttribute("target"), "_blank");
  assert.equal(link?.getAttribute("rel"), "noopener noreferrer");
  assert.match(link?.textContent ?? "", /Create key/u);
  assert.equal(container.querySelector("form, input"), null);
  assert.deepEqual(client.calls, [read]);
});

test("without a page to make a key on, the reason stands in place of the link", async () => {
  const { container } = await draw({
    clients,
    create: { state: "unavailable", why: "no_login" },
    endpoint: configured,
  });
  assert.equal(container.querySelector("a"), null);
  assert.match(container.textContent, /names nobody yet/u);
});

test("a server from before keys were made on a page of their own still shows its address, and says to update", async () => {
  const { container } = await draw({ clients, endpoint: configured });
  assert.equal(container.querySelector("code")?.textContent, configured.url);
  assert.equal(container.querySelector("a"), null);
  assert.match(container.textContent, /until iii is updated/u);
});

test("a key held to a list says so, also when the rest of the answer is not understood", async () => {
  const held = [{ functions: ["a::b"], id: "one", label: "One" }];
  const newer = { clients: held, endpoint: { state: "newer" } };
  for (const shown of [{ clients: held, endpoint: configured }, newer]) {
    // oxlint-disable-next-line no-await-in-loop -- one page after the other
    const { container } = await draw(shown);
    assert.match(container.textContent, /Can use only a::b/u);
    assert.doesNotMatch(container.textContent, /everything offered/u);
  }
});

test("coming back from the key page reads the list again", async () => {
  const { client } = await draw({
    clients,
    create: { state: "open", url: NEW_KEY },
    endpoint: configured,
  });
  assert.deepEqual(client.calls, [read]);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
  });
  assert.deepEqual(client.calls, [read, read]);
});

test("a long list can be opened to every function it holds, and a short one is said whole", async () => {
  const long = ["a::b", "a::c", "a::d", "a::e"];
  const { container } = await draw({
    clients: [
      { functions: long, id: "long", label: "Long" },
      { functions: ["a::b"], id: "short", label: "Short" },
    ],
    endpoint: configured,
  });
  const lists = [...container.querySelectorAll("details")];
  assert.equal(lists.length, 1);
  assert.match(
    lists[0]?.querySelector("summary")?.textContent ?? "",
    /and 1 more/u
  );
  assert.deepEqual(
    [...(lists[0]?.querySelectorAll("li") ?? [])].map(
      ({ textContent }) => textContent
    ),
    long
  );
  assert.match(container.textContent, /Can use only a::b/u);
  assert.match(container.textContent, /unless the key is held to a list/u);
});

test("the keys of iii's own chats stand apart from a person's, and Revoke says what one is", async () => {
  const { container, client, asked, words } = await draw({
    clients: [
      { id: "codex-in-iii", label: "Codex in iii", own: true },
      ...clients,
    ],
    endpoint: configured,
  });
  const [mine, own] = [...container.querySelectorAll("ul")].map(
    ({ textContent }) => textContent
  );
  assert.match(mine ?? "", /Laptop/u);
  assert.doesNotMatch(mine ?? "", /Codex in iii/u);
  assert.match(own ?? "", /Codex in iii/u);
  assert.match(
    container.textContent,
    /Made by iii itself for its own chats\./u
  );
  await act(async () => {
    container
      .querySelector<HTMLButtonElement>('[aria-label="Revoke Codex in iii"]')
      ?.click();
    await Promise.resolve();
  });
  assert.deepEqual(asked, ["Revoke Codex in iii?"]);
  assert.match(words[0] ?? "", /the key of iii's own chat/u);
  assert.deepEqual(client.calls.at(-1), {
    functionId: "connect::mcp-clients::revoke",
    payload: { id: "codex-in-iii" },
  });
});

test("a chat of iii's own whose key was revoked gets a new one by a press, and only then", async () => {
  const { container, client } = await draw({
    clients: [],
    create: { state: "open", url: NEW_KEY },
    endpoint: configured,
    withdrawn: ["Codex in iii"],
  });
  assert.match(container.textContent, /Codex in iii: revoked/u);
  assert.deepEqual(client.calls, [read]);
  await act(async () => {
    container
      .querySelector<HTMLButtonElement>(
        '[aria-label="Make a new key for Codex in iii"]'
      )
      ?.click();
    await Promise.resolve();
  });
  assert.deepEqual(client.calls[1], {
    functionId: "connect::mcp-clients::make-own",
    payload: { label: "Codex in iii" },
  });
  assert.match(container.textContent, /Codex in iii has a new key/u);
});
