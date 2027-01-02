// Run the Connections page against Connect's in-memory engine. Only the surrounding
// console frame and unrelated inventories are supplied by the test.
import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished } from "vitest";

import { PublicUrl, services, suiteName } from "../../src/accounts.ts";
import {
  accountAttempt,
  addClient,
  canSignInHereFn,
  removeClient,
  signInReadiness,
  signInTab,
  updateClient,
} from "../../src/contracts.ts";
import type { Service } from "../../src/contracts.ts";
import { listAccountsLive } from "../../src/functions.ts";
import {
  addClientLive,
  updateClientLive,
  removeClientLive,
} from "../../src/oauth-client-functions.ts";
import { listClientsLive } from "../../src/oauth-client-list.ts";
import { listServicesLive } from "../../src/services.ts";
import { signInTabLive } from "../../src/sign-in-tab.ts";
import { makeWorld, open } from "../harness.ts";
import { answers, readinessFrom } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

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
  const call = (
    id: string,
    payload: Parameters<Answer>[1]
  ): Effect.Effect<
    unknown,
    unknown,
    Effect.Services<
      ReturnType<
        | (typeof listServicesLive)["handler"]
        | (typeof listClientsLive)["handler"]
        | (typeof listAccountsLive)["handler"]
        | (typeof addClientLive)["handler"]
        | (typeof updateClientLive)["handler"]
        | (typeof removeClientLive)["handler"]
        | (typeof signInTabLive)["handler"]
      >
    >
  > => {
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
      // No browser of iii's here: a sign-in opens in a tab of the person's own.
      case canSignInHereFn.id: {
        return Effect.succeed({ ready: false });
      }
      case signInTab.id: {
        return signInTabLive.handler(
          Schema.decodeUnknownSync(signInTab.input)(payload)
        );
      }
      // Nobody comes back from a provider here, so a sign-in the page asks about goes on.
      case accountAttempt.id: {
        return Effect.succeed({ service: service.id, state: "waiting" });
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
      // No provider is reached from here: one that is asked for its endpoints first is offline.
      if (
        id === signInTab.id &&
        service.auth.type === "oauth2" &&
        service.auth.authorization_endpoint === undefined
      ) {
        throw new TypeError("The provider cannot be reached in this test.");
      }
      // The page asks for every row in one call: each is answered as canSignInHereFn is above.
      if (id === signInReadiness.id) {
        return await readinessFrom(async (each, asked) => {
          const one = await run(call(each, asked));
          assert.ok(Exit.isSuccess(one), String(one));
          return one.value;
        }, Schema.decodeUnknownSync(signInReadiness.input)(payload));
      }
      const result = await run(call(id, payload));
      assert.ok(Exit.isSuccess(result), String(result));
      if (id === removeClient.id) {
        await host.fire(id, result.value);
      }
      return result.value;
    }
  );
  const { container, prompts, tabs } = await mountConnections(host);
  assert.ok(
    container.textContent.includes(suiteName(service)),
    container.textContent
  );
  const move = async () => {
    origin = next;
    await host.fire("connect::services::register");
  };
  return { host, container, run, move, prompts, tabs };
};
