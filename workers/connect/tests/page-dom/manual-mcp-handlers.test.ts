// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { status as guardStatus } from "agent-guard/contracts";
import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import {
  functionsList,
  mcpServersList,
  mcpManagedList,
  workersList,
  mcpLoginSignOut,
  mcpLoginStart,
  mcpServersReconnect,
} from "../../src/callees.ts";
import { mcpAccountsList, mcpAccountsManage } from "../../src/contracts.ts";
import { mcpAccountsListLive } from "../../src/mcp-account-rows.ts";
import { mcpAccountsManageLive } from "../../src/mcp-manual.ts";
import { operatorLayer } from "../../src/operator.ts";
import { answers } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import { choose, dialog, fix, has, pressIn } from "./flow-dom.ts";

const fingerprint = "e".repeat(64);
const redirect = "https://console.example.com/mcp-client/oauth/callback";
const login = `https://login.example.org/authorize?response_type=code&redirect_uri=${encodeURIComponent(redirect)}`;
type Server = (typeof mcpServersList.output.Type)["servers"][number];
const manualServer = (name: string, fields: Partial<Server> = {}) => ({
  name,
  transport: "http",
  approved: true,
  manual: true,
  fingerprint,
  state: "needs_login",
  auth: "oauth",
  ...fields,
  target: "https://private.example.org",
  error: { message: "private diagnostic" },
  server_info: { title: "untrusted title" },
});

const manualWorld = (servers: Server[]) => {
  const native = { servers, writes: Array.of<object>() };
  const calls: string[] = [];
  const allowed = [
    mcpLoginStart.id,
    mcpLoginSignOut.id,
    mcpServersReconnect.id,
  ];
  const worker = testLayer({
    name: "connect",
    caller: { worker: "connect" },
    intercept: (request, proceed) => {
      const { functionId, payload } = request;
      calls.push(functionId);
      if (functionId === guardStatus.id) {
        return Effect.succeed({
          deny: ["mcp::notes-*::*"],
          hooked: true,
          mode: "list",
          observers: 1,
          ownSessionReads: [],
          personAnyHarness: [],
          personChats: [],
          personHarnesses: [],
          personTurns: [],
          readOnlyOnly: [],
          registry_loaded: true,
          trustedMcpServers: [],
          unclassified: 0,
        });
      }
      if (functionId === mcpManagedList.id) {
        return Effect.succeed({ servers: [] });
      }
      if (functionId === mcpServersList.id) {
        return Effect.succeed({
          servers: native.servers,
          callback_url: redirect,
        });
      }
      if (functionId === functionsList.id) {
        return Effect.succeed({
          functions: allowed.map((function_id) => ({
            function_id,
            worker_name: "mcp-client",
          })),
        });
      }
      if (functionId === workersList.id) {
        return Effect.succeed({
          workers: [{ name: "mcp-client", status: "connected" }],
        });
      }
      if (allowed.some((id) => id === functionId)) {
        native.writes.push({ functionId, payload });
        return functionId === mcpLoginStart.id
          ? Effect.succeed({
              authorize_url: login,
              redirect_uri: redirect,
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
  const runtime = ManagedRuntime.make(
    serve(mcpAccountsListLive, mcpAccountsManageLive).pipe(
      Layer.provideMerge(worker),
      Layer.provide(operatorLayer({}))
    )
  );
  onTestFinished(async () => {
    await runtime.dispose();
  });
  return { native, calls, runtime };
};

const write = (functionId: string, manual_server: string) => ({
  functionId,
  payload: { manual_server, manual_fingerprint: fingerprint },
});

const render = async (world: ReturnType<typeof manualWorld>) => {
  const other = answers([]);
  const client = fakeConsole(async (id, payload) => {
    if (id === mcpAccountsList.id) {
      return await world.runtime.runPromise(call(mcpAccountsList, {}));
    }
    if (id === mcpAccountsManage.id) {
      const input = Schema.decodeUnknownSync(mcpAccountsManage.input)(payload);
      return await world.runtime.runPromise(
        call(mcpAccountsManage, input).pipe(
          Effect.catchTag("McpAccountRefused", (error) =>
            Effect.fail(typedFailure(id, error))
          )
        )
      );
    }
    return other(id, payload);
  });
  const page = await mountConnections(client);
  const { find, list } = searchList(page.container);
  const check = async (pattern: RegExp) => {
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      assert.match(list()?.textContent ?? "", pattern);
    });
  };
  find("notes-");
  return { ...page, check, list };
};

test("a server challenge goes straight to native consent and a vault account reconnects without a browser", async () => {
  const home = manualServer("notes-home", { auth: "bearer", state: "ready" });
  const publicServer = manualServer("notes-public", {
    auth: "none",
    state: "ready",
  });
  const work = manualServer("notes-work", { auth: "none" });
  const world = manualWorld([work, home, publicServer]);
  const page = await render(world);
  await page.check(/notes-work.*Needs sign-in/u);
  assert.equal(page.list()?.children.length, 3);
  assert.match(
    page.list()?.textContent ?? "",
    /Change the settings for notes-work on this console's MCP page/u
  );
  assert.equal(
    has(page.container, '[aria-label="Open settings for notes-work"]'),
    false
  );
  assert.doesNotMatch(
    page.container.innerHTML,
    /private diagnostic|private\.example|untrusted title/u
  );
  await fix(page.container, "notes-work", "Sign in again");
  await vi.waitFor(() => {
    assert.deepEqual(page.tabs[0]?.sent, [login]);
  });
  world.native.servers = [
    home,
    manualServer("notes-work", { state: "ready", since: 2 }),
    publicServer,
  ];
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
  });
  await page.check(/notes-work.*Connected/u);
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /Connected.*notes-work/u);
  });
  await pressIn(dialog(), "Done");
  await choose(page.container, "notes-home", "Sign in again");
  await vi.waitFor(() => {
    assert.equal(world.native.writes.length, 2);
  });
  await choose(page.container, "notes-work", "Remove");
  await pressIn(dialog(), "Remove");
  await vi.waitFor(() => {
    assert.equal(world.native.writes.length, 3);
  });
  assert.deepEqual(world.native.writes, [
    write(mcpLoginStart.id, work.name),
    write(mcpServersReconnect.id, home.name),
    write(mcpLoginSignOut.id, work.name),
  ]);
  assert.equal(page.tabs.length, 1);
  assert.equal(world.calls.includes("mcp-client::servers::approve"), false);
  for (const id of world.calls) {
    assert.doesNotMatch(id, /^(?:mcp::|secrets::|configuration::)/u);
  }
  assert.doesNotMatch(page.container.innerHTML, /login\.example|Allow agent/u);
});

test("a changed server refuses the displayed action before the native client runs it", async () => {
  const world = manualWorld([manualServer("notes-home")]);
  const page = await render(world);
  await page.check(/notes-home.*Needs sign-in/u);
  world.native.servers = [
    manualServer("notes-home", {
      fingerprint: "d".repeat(64),
      approved: false,
      state: "unapproved",
    }),
  ];
  await fix(page.container, "notes-home", "Sign in again");
  await page.check(/Approve it in its settings before connecting/u);
  assert.match(dialog().textContent, /This connection changed/u);
  assert.equal(page.tabs[0]?.closed, true);
  assert.deepEqual(world.native.writes, []);
  assert.equal(world.calls.includes("mcp-client::servers::approve"), false);
});

test("a legacy console and client give one usable route to settings", async () => {
  const world = manualWorld([
    manualServer("notes-legacy", { fingerprint: "invalid" }),
  ]);
  const page = await render(world);
  await page.check(
    /Change the settings for notes-legacy on this console's MCP page.*can't be managed here yet/u
  );
  assert.doesNotMatch(page.list()?.textContent ?? "", /In Settings, select/u);
  // Nothing that would act on it: only what its menu says of it.
  assert.deepEqual(
    [...(page.list()?.querySelectorAll("button") ?? [])].flatMap((each) =>
      each.disabled ? [] : [each.getAttribute("aria-label")]
    ),
    ["More for notes-legacy"]
  );
});
