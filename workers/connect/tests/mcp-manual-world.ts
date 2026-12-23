import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";

import {
  mcpLoginSignOut,
  mcpLoginStart,
  mcpServersList,
  mcpServersReconnect,
} from "../src/callees.ts";
import type { McpManualAccount, McpManualAction } from "../src/contracts.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import { mcpAccountsManageLive } from "../src/mcp-manual.ts";
import type { Intercept } from "./harness.ts";
import { mcpWorld } from "./mcp-world.ts";

type Row = typeof McpManualAccount.Type;
type Server = (typeof mcpServersList.output.Type)["servers"][number];
export const fingerprint = "e".repeat(64);
const redirect = "https://console.example.com/mcp-client/oauth/callback";
export const login = `https://login.example.org/authorize?response_type=code&redirect_uri=${encodeURIComponent(redirect)}`;
export const manualServer = (
  name: string,
  overrides: Partial<Server> = {}
) => ({
  name,
  transport: "http",
  auth: "oauth",
  approved: true,
  manual: true,
  fingerprint,
  state: "needs_login",
  login: null,
  since: 1,
  target: "https://private.example.org",
  error: { message: "private diagnostic" },
  server_info: { title: "untrusted title" },
  ...overrides,
});
const writes = [mcpLoginStart.id, mcpLoginSignOut.id, mcpServersReconnect.id];

export const manualWorld = (
  servers: Server[],
  entries: readonly object[] = [],
  /** Answers a call before this world does; without an answer the world does. */
  first?: (
    request: Parameters<Intercept>[0]
  ) => ReturnType<Intercept> | undefined
) => {
  const native = {
    servers,
    worker: "mcp-client",
    url: login,
    redirect,
    writes: Array.of<object>(),
  };
  const world = mcpWorld({
    entries,
    deny: ["mcp::notes-*::*", "mcp::cloudflare-*::*"],
    intercept: (request, proceed) => {
      const { functionId, payload } = request;
      const answer = first?.(request);
      if (answer !== undefined) {
        return answer;
      }
      if (functionId === mcpServersList.id) {
        return Effect.succeed({
          servers: native.servers,
          callback_url: redirect,
        });
      }
      if (functionId === "engine::functions::list") {
        return Effect.succeed({
          functions: writes.map((id) => ({
            function_id: id,
            worker_name: native.worker,
          })),
        });
      }
      if (
        writes.some((id) => id === functionId) &&
        Schema.is(mcpServersReconnect.input)(payload)
      ) {
        native.writes.push({ functionId, payload });
        return functionId === mcpLoginStart.id
          ? Effect.succeed({
              authorize_url: native.url,
              redirect_uri: native.redirect,
              expires_at: 100,
            })
          : Effect.succeed({
              state:
                functionId === mcpLoginSignOut.id
                  ? "needs_login"
                  : "connecting",
            });
      }
      return proceed;
    },
  });
  const list = async () => {
    const result = await world.run(mcpAccountsListLive.handler({}));
    assert.ok(Exit.isSuccess(result), String(result));
    assert.equal(result.value.manual_status, "ready");
    assert.ok(result.value.manual);
    return result.value.manual;
  };
  const act = async (row: Row, action: typeof McpManualAction.Type) =>
    await world.run(
      mcpAccountsManageLive.handler({
        server: row.server,
        revision: row.revision,
        action,
      })
    );
  return { ...world, native, list, act };
};
