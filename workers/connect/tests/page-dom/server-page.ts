import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { vi } from "vitest";

import { mcpAccountsList } from "../../src/contracts.ts";
import type { ManualAccount, Proposal } from "../../ui/src/mcp-accounts.ts";
import { answers, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { dialog, pressIn, type } from "./flow-dom.ts";

export const ADD = "connect::mcp-servers::add";
export const DISMISS = "connect::mcp-servers::dismiss";
export const REMOVE = "connect::mcp-servers::remove";
export const BUTTON = "Add a server";
export const host = "mcp.example.com";
export const address = `https://${host}/mcp`;
export const server = "example-com-1";
export const proposal: Proposal = {
  address,
  host,
  id: "6db99910-e8ea-4268-99f6-975429eddb02",
  name: "Project notes",
  why: "To search project notes.",
  proposed_at: "2026-12-01T00:00:00.000Z",
};
export const row: ManualAccount = {
  added_here: true,
  host,
  server,
  actions: ["reconnect"],
  approved: true,
  auth: "none",
  pending: false,
  proof: "proved",
  revision: "a".repeat(64),
  state: "connected",
};
export const pending: ManualAccount = {
  ...row,
  auth: "oauth",
  pending: true,
  actions: ["sign_out"],
  state: "sign_in_again",
  pending_until: "2099-12-01T00:00:00.000Z",
};
export const signIn = {
  next: "sign_in" as const,
  attempt: "6db99910-e8ea-4268-99f6-975429eddb03",
  authorize_url: "https://mcp.example.com/authorize?state=private",
  server,
};
const reply = answers([]);
export interface World {
  proposed?: readonly Proposal[];
  manual?: readonly ManualAccount[];
  unavailable?: boolean;
  disabled?: boolean;
  empty?: boolean;
  held?: Promise<unknown>;
  mcpRead?: Promise<unknown>;
  write?: Parameters<typeof fakeConsole>[0];
}

export const draw = async (world: World = {}) => {
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case mcpAccountsList.id: {
        const { unavailable } = world;
        if (unavailable === true) {
          await world.mcpRead;
          return { manual_status: "cant_check", services: [] };
        }
        const list = {
          manual: world.manual ?? [],
          manual_status: "ready",
          proposed: world.proposed ?? [],
          services: [],
        };
        await world.mcpRead;
        return world.disabled === true ? list : { ...list, can_add: true };
      }
      case "connect::keeper::status": {
        return { keeper: "server", state: "working" };
      }
      case "connect::services::list": {
        await world.held;
        return {
          services:
            world.empty === true ? [] : [service("notes", "Notes", "key")],
        };
      }
      case "connect::accounts::list": {
        return { accounts: [] };
      }
      case "connect::steps::list": {
        return { services: [] };
      }
      case ADD:
      case DISMISS:
      case REMOVE: {
        assert.ok(world.write);
        return await world.write(id, payload);
      }
      default: {
        return await reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client, { panels: true });
  await vi.waitFor(() => {
    assert.match(
      page.container.textContent,
      /Services|Nothing to connect yet/u
    );
  });
  const calls = (id: string) =>
    client.calls
      .filter(({ functionId }) => functionId === id)
      .map(({ payload }) => payload);
  const enter = async () => {
    await page.press(BUTTON);
    const field = dialog().querySelector("input");
    assert.ok(field);
    assert.equal(field.type, "url");
    assert.equal(field.placeholder, address);
    assert.match(
      dialog().textContent,
      /Agents will ask you every time they use it\./u
    );
    type(field, address);
    await pressIn(dialog(), "Connect");
    return field;
  };
  return { ...page, callsFor: calls, client, enter };
};
