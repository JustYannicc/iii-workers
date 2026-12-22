// Run the Connections page against Connect's in-memory engine. Only the surrounding
// console frame and unrelated inventories are supplied by the test.
import assert from "node:assert/strict";

import type { PageRegistration } from "@iii-dev/console-ui";
import { Effect, Exit, Schema } from "effect";
import { constVoid } from "effect/Function";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";

import { PublicUrl, services, suiteName } from "../../src/accounts.ts";
import { addClient, updateClient, removeClient } from "../../src/contracts.ts";
import type { Service } from "../../src/contracts.ts";
import { listAccountsLive } from "../../src/functions.ts";
import {
  addClientLive,
  updateClientLive,
  removeClientLive,
} from "../../src/oauth-client-functions.ts";
import { listClientsLive } from "../../src/oauth-client-list.ts";
import { listServicesLive } from "../../src/services.ts";
import setup from "../../ui/page.tsx";
import { makeWorld, open } from "../harness.ts";
import { answers } from "../service-answers.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const address = "https://now.example.com:8443";
export const current = `${address}/connect/callback`;
const next = "https://later.example.com";
export const target = `${next}/connect/callback`;
export const draw = async (
  service: Service,
  more: Service[] = [],
  planned = next
) => {
  const { run, close } = open(
    makeWorld({ public_address: address, next_public_url: planned })
  );
  onTestFinished(close);
  const start = await run(
    Effect.forEach([service, ...more], (item) => services.set(item.id, item))
  );
  assert.ok(Exit.isSuccess(start), String(start));
  const other = answers([]);
  let origin = address;
  type Answer = Parameters<typeof fakeConsole>[0];
  const call = (id: string, payload: Parameters<Answer>[1]) => {
    switch (id) {
      case "connect::services::list": {
        return listServicesLive.handler({});
      }
      case "connect::clients::list": {
        return listClientsLive.handler({}).pipe(
          Effect.provideService(PublicUrl, {
            get: Effect.succeed(origin),
            tailnet: Effect.succeed(""),
          })
        );
      }
      case addClient.id: {
        return addClientLive.handler(
          Schema.decodeUnknownSync(addClient.input)(payload)
        );
      }
      case updateClient.id: {
        return updateClientLive.handler(
          Schema.decodeUnknownSync(updateClient.input)(payload)
        );
      }
      case removeClient.id: {
        return removeClientLive.handler(
          Schema.decodeUnknownSync(removeClient.input)(payload)
        );
      }
      case "connect::accounts::list": {
        return listAccountsLive.handler({});
      }
      case "connect::mcp-accounts::list":
      case "connect::steps::list": {
        return Effect.succeed({ services: [] });
      }
      default: {
        return Effect.succeed(other(id, payload));
      }
    }
  };
  const host: ReturnType<typeof fakeConsole> = fakeConsole(
    async (id, payload) => {
      const result = await run(call(id, payload));
      assert.ok(Exit.isSuccess(result), String(result));
      if (id === removeClient.id) {
        await host.fire(id, result.value);
      }
      return result.value;
    }
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const pages = new Map<string, PageRegistration>();
  setup({
    iii: host.iii,
    components: {},
    pages: {
      register: (page) => {
        pages.set(page.id, page);
        return constVoid;
      },
    },
  });
  const accounts = pages.get("connect-accounts");
  assert.ok(accounts);
  await act(async () => {
    root.render(
      createElement(accounts.render, { panelSide: "left", tabId: "one" })
    );
    await Promise.resolve();
  });
  assert.ok(
    container.textContent.includes(suiteName(service)),
    container.textContent
  );
  const move = async () => {
    origin = next;
    await host.fire("connect::services::register");
  };
  return { host, container, run, move };
};
