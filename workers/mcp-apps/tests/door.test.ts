// The door on a test worker: stand-ins for the engine's function listing and for two apps, and
// MCP requests sent the way iii's http worker hands them over.
import assert from "node:assert/strict";

import { preCall } from "agent-guard/contracts";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { createLogger } from "evlog";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { test } from "vitest";

import { approvalResolved, mcp, PendingResolved } from "../src/contracts.ts";
import {
  approvalGate,
  approvalResolve,
  functionsInfo,
  functionsList,
} from "../src/engine.ts";
import type { ListedFunction } from "../src/engine.ts";
import {
  approvalResolvedLive,
  HeldCalls,
  heldCallsLayer,
  RESOLVED_EVENT,
} from "../src/held.ts";
import { offerOfServer } from "../src/mcp-client.ts";
import { mcpLive } from "../src/mcp.ts";
import { offerOf } from "../src/offer.ts";
import { settings } from "../src/settings.ts";

const Message = Schema.Struct({ message: Schema.String });
const fn = (id: string) =>
  defineFunction({ description: id, id, input: Message, output: Message });

// Two apps as the engine lists them: shop with a view, a view-only helper, a function open to
// both that changes things, and one with no view; vault with a view-only function of its own.
// Their view-only functions say who calls them (callers), as every build since that mark does.
const LISTING: Record<string, readonly ListedFunction[]> = {
  shop: [
    {
      description: "Greets.",
      function_id: "shop::greet",
      metadata: {
        read_only: true,
        ui: {
          resourceUri: "ui://shop/greet.html",
          visibility: ["model", "app"],
        },
        ui_read: "shop::ui-read",
      },
    },
    {
      function_id: "shop::shout",
      metadata: {
        callers: "any",
        read_only: true,
        ui: { visibility: ["app"] },
      },
    },
    {
      function_id: "shop::refuse",
      metadata: {
        callers: "any",
        read_only: true,
        ui: { visibility: ["app"] },
      },
    },
    {
      function_id: "shop::rename",
      metadata: { ui: { visibility: ["model", "app"] } },
    },
    { function_id: "shop::welcome", metadata: null },
    // Never offered, whatever their ui says: page-only, a credential, an event, plumbing.
    {
      function_id: "shop::cancel",
      metadata: { callers: "app", ui: { visibility: ["app"] } },
    },
    {
      function_id: "shop::token",
      metadata: {
        read_only: true,
        returns_credential: "the person's browser, to sign in",
        ui: { visibility: ["model", "app"] },
      },
    },
    {
      function_id: "shop::on-sold",
      metadata: { ui: { visibility: ["app"] } },
      private: true,
    },
    {
      function_id: "shop::sweep",
      metadata: { internal: true, ui: { visibility: ["app"] } },
    },
    {
      function_id: "shop::ui-read",
      metadata: { internal: true },
    },
  ],
  // iii's mcp-client with two servers, as the engine lists its functions: board has a view.
  "mcp-client": [
    {
      description: "Draws a board.",
      function_id: "mcp::board::draw_board",
      metadata: {
        mcp: {
          annotations: { readOnlyHint: true },
          server: "board",
          tool: "draw_board",
        },
        ui: { resourceUri: "ui://board/app.html" },
        ui_read: "mcp::board::ui::read",
      },
    },
    {
      function_id: "mcp::board::save_board",
      metadata: {
        mcp: { server: "board", tool: "save_board" },
        ui: { visibility: ["app"] },
      },
    },
    {
      function_id: "mcp::board::erase_all",
      metadata: { mcp: { server: "board", tool: "erase_all" } },
    },
    {
      function_id: "mcp::board::instructions",
      metadata: { mcp: { instructions: true, server: "board" } },
    },
    { function_id: "mcp::board::resources::read", metadata: null },
    {
      function_id: "mcp::board::ui::read",
      metadata: { internal: true, mcp: { server: "board", views: true } },
    },
    {
      function_id: "mcp::other::wipe",
      metadata: { mcp: { server: "other", tool: "wipe" } },
    },
    { function_id: "mcp-client::servers::list", metadata: null },
  ],
  vault: [
    {
      function_id: "vault::wipe",
      metadata: { callers: "any", ui: { visibility: ["app"] } },
    },
  ],
};

const calls: string[] = [];
let listings = 0;

class Refused extends Schema.TaggedError<Refused>()("Refused", {
  why: Schema.String,
}) {}
const refuse = defineFunction({
  description: "Always refuses.",
  error: Refused,
  id: "shop::refuse",
  input: Message,
  output: Message,
});
const echo = (id: string, answer: (message: string) => string = (m) => m) =>
  implement(fn(id), ({ message }) =>
    Effect.sync(() => {
      calls.push(id);
      return { message: answer(message) };
    })
  );

const boardDraw = defineFunction({
  description: "Draws a board, as mcp-client answers.",
  id: "mcp::board::draw_board",
  input: Schema.Struct({ title: Schema.optionalKey(Schema.String) }),
  output: Schema.Record(Schema.String, Schema.Json),
});
const boardView = defineFunction({
  description: "mcp-client's view reader.",
  id: "mcp::board::ui::read",
  input: Schema.Struct({ uri: Schema.String }),
  output: Schema.Record(Schema.String, Schema.Json),
});

const engine = serve(
  implement(boardDraw, () =>
    Effect.succeed({
      _meta: { seen: true },
      content: [
        { text: "drawn", type: "text" },
        { data: "QUJD", mime: "image/png", type: "image" },
      ],
      structuredContent: { checkpointId: "c-1" },
    })
  ),
  implement(boardView, ({ uri }) =>
    Effect.succeed({
      _meta: { ui: { csp: { resourceDomains: ["https://esm.sh"] } } },
      mimeType: "text/html;profile=mcp-app",
      text: "<html>board</html>",
      uri,
    })
  ),
  implement(functionsList, ({ worker }) =>
    Effect.suspend(() => {
      listings += 1;
      return worker === "broken"
        ? Effect.die(new Error("the engine is away"))
        : Effect.succeed({ functions: LISTING[worker] ?? [] });
    })
  ),
  implement(refuse, () => Effect.fail(new Refused({ why: "never" }))),
  implement(functionsInfo, ({ function_ids }) =>
    Effect.succeed({
      functions: function_ids.map((id) => ({
        function_id: id,
        request_schema: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          properties: { message: { type: "string" } },
          type: "object",
        },
        response_schema: id.startsWith("mcp::")
          ? {
              properties: {
                content: { type: "array" },
                structuredContent: {
                  $schema: "https://json-schema.org/draft/2020-12/schema",
                  properties: { checkpointId: { type: "string" } },
                  type: "object",
                },
              },
              required: ["content"],
              type: "object",
            }
          : { type: "object" },
      })),
    })
  ),
  echo("shop::greet"),
  echo("shop::shout", (m) => m.toUpperCase()),
  echo("shop::rename"),
  echo("shop::cancel"),
  echo("shop::token", () => "secret"),
  echo("shop::on-sold"),
  echo("shop::sweep"),
  echo("vault::wipe", () => "wiped"),
  implement(
    defineFunction({
      description: "x",
      id: "shop::ui-read",
      input: Schema.Struct({ uri: Schema.String }),
      output: Schema.Struct({
        _meta: Schema.Record(Schema.String, Schema.Json),
        mimeType: Schema.String,
        text: Schema.String,
        uri: Schema.String,
      }),
    }),
    ({ uri }) =>
      Effect.succeed({
        _meta: { ui: { prefersBorder: true } },
        mimeType: "text/html;profile=mcp-app",
        text: "<html>greet</html>",
        uri,
      })
  )
);

/** The route's caller: iii's http worker, running the route. */
const HTTP = { function: "http::on-request", worker: "http" };

/**
 * How agent-guard and approval-gate answer in a test: `absent` registers no function. A held
 * call is decided by a person (`allow` or `deny`), whose decision approval-gate's event hands to
 * the door's observer, or never; `forged` sends an allow through the observer from something
 * other than that event.
 */
interface Hooks {
  readonly guard: "continue" | "deny" | "absent";
  readonly gate:
    | "continue"
    | "deny"
    | "absent"
    | "hold-allow"
    | "hold-deny"
    | "hold-never"
    | "hold-forged"
    | "hold-wrong-observer"
    | "broken";
}
const ANSWERING: Hooks = { gate: "continue", guard: "continue" };

/** What the hooks were asked, and what the door told approval-gate, in order. */
const asked: { readonly id: string; readonly payload: unknown }[] = [];

/** `approval::on-pending-resolved`, as approval-gate raises it. */
const resolvedEvent = defineFunction({
  description: "approval-gate's event, standing in.",
  id: RESOLVED_EVENT,
  input: PendingResolved,
  output: PendingResolved,
});

const hookStandIns = (hooks: Hooks) => {
  const guard = implement(preCall, (input) =>
    Effect.sync(() => {
      asked.push({ id: preCall.id, payload: input });
      return hooks.guard === "deny"
        ? { decision: "deny" as const, reason: "shop is not for agents here" }
        : { decision: "continue" as const };
    })
  );
  const gate = implement(approvalGate, (input) =>
    Effect.gen(function* standInGate() {
      asked.push({ id: approvalGate.id, payload: input });
      if (hooks.gate === "broken") {
        return yield* Effect.die(new Error("the gate broke"));
      }
      if (hooks.gate === "continue" || hooks.gate === "deny") {
        return hooks.gate === "deny"
          ? { decision: "deny" as const, reason: "a rule says no" }
          : { decision: "continue" as const };
      }
      const decision = {
        function_call_id: input.call.id,
        outcome: hooks.gate === "hold-deny" ? "deny" : "allow",
        reason: hooks.gate === "hold-deny" ? "not today" : null,
        session_id: input.session_id,
      };
      if (
        hooks.gate === "hold-allow" ||
        hooks.gate === "hold-deny" ||
        hooks.gate === "hold-wrong-observer"
      ) {
        // A person decides in the console; approval-gate raises its event.
        yield* Effect.forkDetach(call(resolvedEvent, decision));
      }
      if (hooks.gate === "hold-forged") {
        // The door's observer, but not approval-gate's event calling.
        const { observerId } = yield* HeldCalls;
        yield* Effect.forkDetach(
          call(
            approvalResolved,
            { input: decision },
            { metadata: { __test_observer: observerId } }
          )
        );
      }
      return { decision: "hold" as const };
    })
  );
  // approval-gate's event; the engine hands it to the door's observer, the event named as caller.
  const event = implement(resolvedEvent, (decision) =>
    Effect.gen(function* raise() {
      const { observerId } = yield* HeldCalls;
      // approval-gate's own event, but delivered through an observer that is not the door's.
      const through =
        hooks.gate === "hold-wrong-observer"
          ? "mcp-apps::approvals::someone-else"
          : observerId;
      yield* call(
        approvalResolved,
        { input: decision },
        { metadata: { __test_observer: through } }
      ).pipe(Effect.orDie);
      return decision;
    })
  );
  const resolve = implement(approvalResolve, (input) =>
    Effect.sync(() => {
      asked.push({ id: approvalResolve.id, payload: input });
      return { resolved: true };
    })
  );
  return [
    ...(hooks.guard === "absent" ? [] : [guard]),
    ...(hooks.gate === "absent" ? [] : [gate]),
    event,
    resolve,
  ];
};

const door = (
  closedApps: readonly string[] = [],
  options: {
    readonly openServers?: readonly string[];
    readonly caller?: { readonly worker: string; readonly function?: string };
    readonly env?: Readonly<Record<string, string>>;
    readonly hooks?: Hooks;
    readonly callTimeoutSeconds?: number;
  } = {}
) =>
  Layer.mergeAll(
    serve(mcpLive, approvalResolvedLive),
    serve(...hookStandIns(options.hooks ?? ANSWERING)),
    engine
  ).pipe(
    // The door's environment, as whoever runs the engine gives it; empty unless a test says.
    Layer.provide(
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: options.env ?? {} }))
    ),
    Layer.provide(
      Layer.mergeAll(
        settings.of({
          callTimeoutSeconds: options.callTimeoutSeconds ?? 5,
          closedApps,
          hookTimeoutSeconds: 5,
          mcpClient: "mcp-client",
          openServers: options.openServers ?? ["board"],
          origins: ["http://127.0.0.1:8418"],
        }),
        heldCallsLayer
      )
    ),
    Layer.provideMerge(
      testLayer({ caller: options.caller ?? HTTP, name: "mcp-apps" })
    )
  );

/** POST one MCP message to `/mcp/<app>`; the HTTP answer, its body parsed. */
const post = async (
  app: string,
  body: unknown,
  options: {
    headers?: Record<string, string>;
    closed?: readonly string[];
    openServers?: readonly string[];
    caller?: { readonly worker: string; readonly function?: string };
    env?: Readonly<Record<string, string>>;
    hooks?: Hooks;
    callTimeoutSeconds?: number;
  } = {}
) => {
  const answer = await Effect.runPromise(
    call(mcp, {
      body: Schema.decodeUnknownSync(Schema.Json)(body ?? null),
      headers: options.headers ?? {},
      method: "POST",
      path: "/mcp/:app",
      path_params: { app },
      query_params: {},
    }).pipe(
      Effect.provide(
        door(options.closed, {
          caller: options.caller ?? HTTP,
          callTimeoutSeconds: options.callTimeoutSeconds ?? 5,
          env: options.env ?? {},
          hooks: options.hooks ?? ANSWERING,
          openServers: options.openServers ?? ["board"],
        })
      )
    )
  );
  assert.ok(answer !== null);
  const parsed: unknown =
    answer.body === "" ? undefined : JSON.parse(answer.body);
  return { body: parsed, status: answer.status_code };
};

/** A JSON-RPC answer as the tests read it. */
const Answer = Schema.Struct({
  error: Schema.optionalKey(
    Schema.Struct({ code: Schema.Int, message: Schema.String })
  ),
  result: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
});
const Tools = Schema.Array(
  Schema.Struct({
    _meta: Schema.Json,
    annotations: Schema.optionalKey(Schema.Json),
    inputSchema: Schema.Record(Schema.String, Schema.Json),
    name: Schema.String,
  })
);

const rpc = async (
  app: string,
  method: string,
  params: Record<string, unknown> = {},
  options: Parameters<typeof post>[2] = {}
) => {
  const { body, status } = await post(
    app,
    {
      id: 1,
      jsonrpc: "2.0",
      method,
      params,
    },
    options
  );
  assert.equal(status, 200);
  return Schema.decodeUnknownSync(Answer)(body);
};

test("the door answers the http worker only: another worker handing it a request passes as nobody's view", async () => {
  const callers = [
    { function: "shop-other::relay", worker: "shop-other" },
    { worker: "iii-cli:call" },
  ];
  const answers = await Promise.all(
    callers.map(
      async (caller) =>
        await post(
          "shop",
          { id: 1, jsonrpc: "2.0", method: "tools/list" },
          { caller }
        )
    )
  );
  for (const [index, { body, status }] of answers.entries()) {
    assert.equal(status, 403, callers[index]?.worker);
    assert.match(JSON.stringify(body), /http worker only/u);
  }
});

test("MCP_APPS_HTTP_WORKER names the worker the door answers, in place of http", async () => {
  const list = { id: 1, jsonrpc: "2.0", method: "tools/list" };
  const env = { MCP_APPS_HTTP_WORKER: "edge-http" };
  const [named, stock] = await Promise.all([
    post("shop", list, { caller: { worker: "edge-http" }, env }),
    post("shop", list, { caller: HTTP, env }),
  ]);
  assert.equal(named.status, 200);
  assert.equal(stock.status, 403);
  assert.match(JSON.stringify(stock.body), /edge-http worker only/u);
});

test("the door run outside any invocation answers nobody: it fails closed", async () => {
  const answer = await Effect.runPromise(
    mcpLive
      .handler({
        body: { id: 1, jsonrpc: "2.0", method: "tools/list" },
        headers: {},
        method: "POST",
        path: "/mcp/:app",
        path_params: { app: "shop" },
        query_params: {},
      })
      .pipe(
        Effect.provideService(EvlogLogger, createLogger()),
        Effect.provide(
          Layer.mergeAll(
            settings.of({
              callTimeoutSeconds: 5,
              closedApps: [],
              hookTimeoutSeconds: 5,
              mcpClient: "mcp-client",
              openServers: [],
              origins: [],
            }),
            heldCallsLayer,
            testLayer({ name: "mcp-apps" })
          )
        )
      )
  );
  assert.equal(answer?.status_code, 403);
});

test("an app's address lists its functions with ui metadata, and only them", async () => {
  const { result } = await rpc("shop", "tools/list");
  const tools = Schema.decodeUnknownSync(Tools)(result?.tools);
  assert.deepEqual(
    tools.map((tool) => [tool.name, tool._meta]),
    [
      [
        "shop__greet",
        {
          ui: {
            resourceUri: "ui://shop/greet.html",
            visibility: ["model", "app"],
          },
          "ui/resourceUri": "ui://shop/greet.html",
        },
      ],
      ["shop__shout", { ui: { visibility: ["app"] } }],
      ["shop__refuse", { ui: { visibility: ["app"] } }],
      // Open to both and not read-only: offered to the model alone, so views may not call it.
      ["shop__rename", { ui: { visibility: ["model"] } }],
    ]
  );
  assert.deepEqual(tools[0]?.annotations, { readOnlyHint: true });
  assert.equal(tools[0]?.inputSchema.$schema, undefined);
});

test("a call runs the app's function and answers its output as text and structured content", async () => {
  const { result } = await rpc("shop", "tools/call", {
    arguments: { message: "Hi" },
    name: "shop__shout",
  });
  assert.deepEqual(result, {
    content: [{ text: '{"message":"HI"}', type: "text" }],
    structuredContent: { message: "HI" },
  });
});

test("an MCP server through mcp-client has an address of its own, with its tools under their own names", async () => {
  const { result } = await rpc("mcp::board", "tools/list");
  const tools = Schema.decodeUnknownSync(
    Schema.Array(
      Schema.Struct({
        _meta: Schema.Json,
        annotations: Schema.optionalKey(Schema.Json),
        name: Schema.String,
        outputSchema: Schema.optionalKey(Schema.Json),
      })
    )
  )(result?.tools);
  assert.deepEqual(tools.map((tool) => tool.name).toSorted(), [
    "draw_board",
    "erase_all",
    "save_board",
  ]);
  const draw = tools.find((tool) => tool.name === "draw_board");
  assert.deepEqual(draw?._meta, {
    ui: { resourceUri: "ui://board/app.html", visibility: ["model", "app"] },
    "ui/resourceUri": "ui://board/app.html",
  });
  // No outputSchema: mcp-client may leave a large structuredContent out of a result.
  assert.equal(draw?.outputSchema, undefined);
  assert.deepEqual(draw?.annotations, { readOnlyHint: true });
  assert.deepEqual(tools.find((tool) => tool.name === "save_board")?._meta, {
    ui: { visibility: ["app"] },
  });
  // A tool that changes things is offered to the model alone, so its views cannot call it.
  assert.deepEqual(tools.find((tool) => tool.name === "erase_all")?._meta, {
    ui: { visibility: ["model"] },
  });
});

test("an MCP server's tool result passes through as the server sent it", async () => {
  const { result } = await rpc("mcp::board", "tools/call", {
    arguments: {},
    name: "draw_board",
  });
  assert.deepEqual(result, {
    _meta: { seen: true },
    content: [
      { text: "drawn", type: "text" },
      { data: "QUJD", mimeType: "image/png", type: "image" },
    ],
    structuredContent: { checkpointId: "c-1" },
  });
});

test("an MCP server's view is read through its own reader, at the server's own address", async () => {
  const { result } = await rpc("mcp::board", "resources/read", {
    uri: "ui://board/app.html",
  });
  assert.deepEqual(result, {
    contents: [
      {
        _meta: { ui: { csp: { resourceDomains: ["https://esm.sh"] } } },
        mimeType: "text/html;profile=mcp-app",
        text: "<html>board</html>",
        uri: "ui://board/app.html",
      },
    ],
  });
});

test("another server's tools, and the server's own non-tools, are unknown at its address", async () => {
  const names = ["wipe", "mcp__other__wipe", "instructions", "read"];
  const answers = await Promise.all(
    names.map(
      async (name) =>
        await rpc("mcp::board", "tools/call", { arguments: {}, name })
    )
  );
  assert.deepEqual(
    answers.map(({ error }) => error?.code),
    names.map(() => -32_602)
  );
});

test("mcp-client's servers are never offered together under its own name", async () => {
  const together = await post("mcp-client", {
    id: 1,
    jsonrpc: "2.0",
    method: "tools/list",
  });
  assert.equal(together.status, 404);
  // Closing mcp-client closes every server of it.
  const closed = await post(
    "mcp::board",
    { id: 1, jsonrpc: "2.0", method: "tools/list" },
    { closed: ["mcp-client"] }
  );
  assert.equal(closed.status, 404);
});

test("an MCP server whose view has no reader of its own is offered without the view", () => {
  const offer = offerOfServer("board", [
    {
      function_id: "mcp::board::draw_board",
      metadata: {
        mcp: { server: "board", tool: "draw_board" },
        ui: { resourceUri: "ui://board/app.html" },
        ui_read: "mcp::other::ui::read",
      },
    },
    { function_id: "mcp::other::ui::read", metadata: { internal: true } },
  ]);
  assert.equal(offer.tools.get("draw_board")?.view, undefined);
  assert.match(offer.left.join("\n"), /no reader of board/u);
});

test("an MCP server has no address until a person opens it", async () => {
  const closed = await post(
    "mcp::board",
    { id: 1, jsonrpc: "2.0", method: "tools/list" },
    { openServers: [] }
  );
  assert.equal(closed.status, 404);
  assert.match(JSON.stringify(closed.body), /openServers/u);
});

test("a view of one app cannot reach another app's function or view through its address", async () => {
  calls.length = 0;
  const cross = await rpc("shop", "tools/call", {
    arguments: { message: "x" },
    name: "vault__wipe",
  });
  assert.deepEqual(cross.error, {
    code: -32_602,
    message: "Unknown tool: vault__wipe",
  });
  const unlisted = await rpc("shop", "tools/call", {
    arguments: { message: "x" },
    name: "shop__welcome",
  });
  assert.equal(unlisted.error?.code, -32_602);
  const otherView = await rpc("shop", "resources/read", {
    uri: "ui://vault/wipe.html",
  });
  assert.equal(otherView.error?.code, -32_002);
  assert.deepEqual(calls, []);
});

test("a function whose tool name would read back as another id is left out", () => {
  const offer = offerOf("shop", [
    { function_id: "shop::a__b", metadata: { ui: { visibility: ["app"] } } },
    { function_id: "shop_::c", metadata: { ui: { visibility: ["app"] } } },
  ]);
  assert.equal(offer.tools.size, 0);
  assert.equal(offer.left.length, 2);
});

test("an empty batch is an invalid request", async () => {
  const { body, status } = await post("shop", []);
  assert.equal(status, 400);
  assert.deepEqual(body, {
    error: { code: -32_600, message: "Invalid Request" },
    id: null,
    jsonrpc: "2.0",
  });
});

test("a view address that climbs out of the app's own is refused", () => {
  const offer = offerOf("probe", [
    {
      function_id: "probe::show",
      metadata: {
        ui: {
          resourceUri: "ui://probe/../shop/greet.html",
        },
        ui_read: "probe::ui-read",
      },
    },
    { function_id: "probe::ui-read", metadata: { internal: true } },
  ]);
  assert.equal(offer.tools.get("probe__show")?.view, undefined);
});

test("an app cannot claim another app's view address", () => {
  const offer = offerOf("vault", [
    {
      function_id: "vault::show",
      metadata: {
        ui: { resourceUri: "ui://shop/greet.html" },
        ui_read: "shop::ui-read",
      },
    },
  ]);
  assert.equal(offer.tools.get("vault__show")?.view, undefined);
  assert.equal(offer.left.length, 1);
});

test("the views are resources, read through the app's ui_read function", async () => {
  const listed = await rpc("shop", "resources/list");
  assert.deepEqual(listed.result, {
    resources: [
      {
        mimeType: "text/html;profile=mcp-app",
        name: "shop/greet.html",
        uri: "ui://shop/greet.html",
      },
    ],
  });
  const read = await rpc("shop", "resources/read", {
    uri: "ui://shop/greet.html",
  });
  assert.deepEqual(read.result, {
    contents: [
      {
        _meta: { ui: { prefersBorder: true } },
        mimeType: "text/html;profile=mcp-app",
        text: "<html>greet</html>",
        uri: "ui://shop/greet.html",
      },
    ],
  });
});

test("initialize answers the protocol version asked for when it knows it", async () => {
  const { result } = await rpc("shop", "initialize", {
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
    protocolVersion: "2025-06-18",
  });
  assert.equal(result?.protocolVersion, "2025-06-18");
  assert.deepEqual(result?.serverInfo, {
    name: "mcp-apps/shop",
    version: "0.0.1",
  });
});

test("a notification gets 202 and no body; an unknown method an error", async () => {
  const note = await post("shop", {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.deepEqual(note, { body: undefined, status: 202 });
  const unknown = await rpc("shop", "sampling/createMessage");
  assert.equal(unknown.error?.code, -32_601);
});

test("an app with nothing for the door, or a closed one, has no address", async () => {
  const shop = { id: 1, jsonrpc: "2.0", method: "initialize" };
  const nobody = await post("nobody", shop);
  assert.equal(nobody.status, 404);
  const closed = await post("shop", shop, {
    closed: ["shop"],
  });
  assert.equal(closed.status, 404);
});

test("a browser page is let in only from a listed origin; a request with no origin is let in", async () => {
  const message = { id: 1, jsonrpc: "2.0", method: "ping" };
  const from = async (origin?: string) => {
    const answer = await post(
      "shop",
      message,
      origin === undefined ? {} : { headers: { origin } }
    );
    return answer.status;
  };
  assert.equal(await from("https://elsewhere.example.com"), 403);
  // A view's sandbox is often on localhost: running here earns no trust.
  assert.equal(await from("http://localhost:8081"), 403);
  assert.equal(await from("http://127.0.0.1:8419"), 403);
  assert.equal(await from("null"), 403);
  assert.equal(await from("http://127.0.0.1:8418"), 200);
  assert.equal(await from(), 200);
});

test("a failing function answers isError with what it said", async () => {
  const { result } = await rpc("shop", "tools/call", {
    arguments: { message: 42 },
    name: "shop__greet",
  });
  assert.equal(result?.isError, true);
  assert.match(
    JSON.stringify(result?.content),
    /invalid_input: invalid input for shop::greet/u
  );
});

test("a typed failure answers isError with its tag and fields", async () => {
  const { result } = await rpc("shop", "tools/call", {
    arguments: { message: "x" },
    name: "shop__refuse",
  });
  assert.equal(result?.isError, true);
  assert.deepEqual(result?.content, [
    { text: 'Refused {"why":"never"}', type: "text" },
  ]);
});

test("when the engine cannot be listed, each message says so", async () => {
  const { body, status } = await post("broken", [
    { id: 1, jsonrpc: "2.0", method: "tools/list" },
    { id: 2, jsonrpc: "2.0", method: "ping" },
  ]);
  assert.equal(status, 200);
  const answers = Schema.decodeUnknownSync(Schema.Array(Answer))(body);
  assert.equal(answers[0]?.error?.code, -32_603);
  assert.deepEqual(answers[1]?.result, {});
});

test("a batch reads the app's functions from the engine once", async () => {
  listings = 0;
  const { body } = await post("shop", [
    { id: 1, jsonrpc: "2.0", method: "tools/list" },
    { id: 2, jsonrpc: "2.0", method: "resources/list" },
    {
      id: 3,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: { message: "a" }, name: "shop__shout" },
    },
  ]);
  assert.equal(listings, 1);
  const answers = Schema.decodeUnknownSync(Schema.Array(Answer))(body);
  assert.deepEqual(
    answers.map((answer) => answer.error),
    [undefined, undefined, undefined]
  );
});

/** A tool call's answer: what the MCP host is shown, and whether it is a refusal. */
const callTool = async (
  name: string,
  options: Parameters<typeof post>[2] = {}
) => {
  const { error, result } = await rpc(
    "shop",
    "tools/call",
    { arguments: { message: "hi" }, name },
    options
  );
  return {
    error,
    isError: result?.isError === true,
    text: JSON.stringify(result?.content ?? null),
  };
};

test("page-only, credential-returning, private and internal functions are never tools, and calling one is an unknown tool", async () => {
  const hidden = [
    "shop::cancel",
    "shop::token",
    "shop::on-sold",
    "shop::sweep",
  ];
  const { result } = await rpc("shop", "tools/list");
  const names = new Set(
    Schema.decodeUnknownSync(Tools)(result?.tools).map((tool) => tool.name)
  );
  calls.length = 0;
  asked.length = 0;
  const tools = hidden.map((id) => id.replaceAll("::", "__"));
  const answers = await Promise.all(
    tools.map(async (tool) => await callTool(tool))
  );
  for (const [index, tool] of tools.entries()) {
    assert.equal(names.has(tool), false, tool);
    assert.deepEqual(answers[index]?.error, {
      code: -32_602,
      message: `Unknown tool: ${tool}`,
    });
  }
  // Not run, and no hook was even asked.
  assert.deepEqual(calls, []);
  assert.deepEqual(asked, []);
  const offer = offerOf("shop", LISTING.shop ?? []);
  assert.deepEqual(
    offer.left.filter((why) => why.includes("never offered")).length,
    hidden.length
  );
});

test("each call asks agent-guard, then approval-gate, under the door's own session and a call id of its own", async () => {
  asked.length = 0;
  const answer = await callTool("shop__shout");
  assert.equal(answer.isError, false);
  assert.deepEqual(
    asked.map(({ id }) => id),
    ["agent-guard::pre-call", "approval::gate"]
  );
  const guard = Schema.decodeUnknownSync(
    Schema.Struct({
      call: Schema.Struct({
        function_id: Schema.String,
        namespace: Schema.String,
      }),
      session_id: Schema.String,
    })
  )(asked[0]?.payload);
  const gate = Schema.decodeUnknownSync(approvalGate.input)(asked[1]?.payload);
  assert.deepEqual(guard.call, {
    function_id: "shop::shout",
    namespace: "default",
  });
  assert.match(guard.session_id, /^mcp-apps:[0-9a-f-]{36}$/u);
  assert.equal(gate.session_id, guard.session_id);
  assert.equal(gate.turn_id, guard.session_id);
  assert.equal(gate.point, "pre_call");
  assert.deepEqual(gate.call.arguments, { message: "hi" });
  assert.equal(gate.call.function_id, "shop::shout");
  assert.match(gate.call.id, /^[0-9a-f-]{36}$/u);
});

test("agent-guard's deny refuses the call with its reason; the function never runs", async () => {
  calls.length = 0;
  const answer = await callTool("shop__shout", {
    hooks: { gate: "continue", guard: "deny" },
  });
  assert.equal(answer.isError, true);
  assert.match(
    answer.text,
    /Refused by agent-guard: shop is not for agents here/u
  );
  assert.deepEqual(calls, []);
});

test("with no agent-guard to answer, every call is refused, a read-only one too", async () => {
  calls.length = 0;
  const answer = await callTool("shop__shout", {
    hooks: { gate: "continue", guard: "absent" },
  });
  assert.equal(answer.isError, true);
  assert.match(
    answer.text,
    /agent-guard did not answer \(function_not_found\)/u
  );
  assert.deepEqual(calls, []);
});

test("with no approval-gate running, a read-only function runs and one that may change things is refused", async () => {
  calls.length = 0;
  const hooks: Hooks = { gate: "absent", guard: "continue" };
  const read = await callTool("shop__shout", { hooks });
  assert.equal(read.isError, false);
  assert.match(read.text, /HI/u);
  const write = await callTool("shop__rename", { hooks });
  assert.equal(write.isError, true);
  assert.match(write.text, /no approval-gate runs on this engine/u);
  assert.deepEqual(calls, ["shop::shout"]);
});

test("approval-gate's deny refuses the call with its reason", async () => {
  calls.length = 0;
  const answer = await callTool("shop__rename", {
    hooks: { gate: "deny", guard: "continue" },
  });
  assert.equal(answer.isError, true);
  assert.match(answer.text, /Refused by approval-gate: a rule says no/u);
  assert.deepEqual(calls, []);
});

test("a held call waits for the person: allowed, it runs", async () => {
  calls.length = 0;
  const answer = await callTool("shop__rename", {
    // The stand-in gate's event comes from this test worker, standing in for approval-gate.
    hooks: { gate: "hold-allow", guard: "continue" },
  });
  assert.equal(answer.isError, false, answer.text);
  assert.deepEqual(calls, ["shop::rename"]);
});

test("a held call the person denies is refused with their reason", async () => {
  calls.length = 0;
  const answer = await callTool("shop__rename", {
    hooks: { gate: "hold-deny", guard: "continue" },
  });
  assert.equal(answer.isError, true);
  assert.match(
    answer.text,
    /a person denied shop::rename in approval-gate: not today/u
  );
  assert.deepEqual(calls, []);
});

test("a held call nobody decides in time is refused, taken off the person's list, and never runs", async () => {
  calls.length = 0;
  asked.length = 0;
  const answer = await callTool("shop__rename", {
    callTimeoutSeconds: 1,
    hooks: { gate: "hold-never", guard: "continue" },
  });
  assert.equal(answer.isError, true);
  assert.match(answer.text, /Not approved in time: shop::rename waited 1s/u);
  assert.deepEqual(calls, []);
  const gate = Schema.decodeUnknownSync(approvalGate.input)(asked[1]?.payload);
  assert.deepEqual(asked[2], {
    id: "approval::resolve",
    payload: {
      decision: "deny",
      function_call_id: gate.call.id,
      reason:
        "not approved in time: the MCP host's call through mcp-apps stopped waiting",
      session_id: gate.session_id,
    },
  });
});

test("a release other than approval-gate's event through the door's own observer releases nothing", async () => {
  calls.length = 0;
  // Through the observer, but not from the event: the gate's own function calls it.
  const answer = await callTool("shop__rename", {
    callTimeoutSeconds: 1,
    hooks: { gate: "hold-forged", guard: "continue" },
  });
  assert.equal(answer.isError, true);
  assert.match(answer.text, /Not approved in time/u);
  assert.deepEqual(calls, []);
  // Called directly, not through the observer, it releases nothing either.
  const direct = await Effect.runPromise(
    call(approvalResolved, {
      input: {
        function_call_id: "c-1",
        outcome: "allow",
        session_id: "mcp-apps:s-1",
      },
    }).pipe(Effect.provide(door()))
  );
  assert.deepEqual(direct, { released: false });
});

test("approval-gate's own event through another observer releases nothing", async () => {
  calls.length = 0;
  const answer = await callTool("shop__rename", {
    callTimeoutSeconds: 1,
    hooks: { gate: "hold-wrong-observer", guard: "continue" },
  });
  assert.equal(answer.isError, true);
  assert.match(answer.text, /Not approved in time/u);
  assert.deepEqual(calls, []);
});

test("an approval-gate that fails is not an absent one: a read-only call is refused too", async () => {
  calls.length = 0;
  const answer = await callTool("shop__shout", {
    hooks: { gate: "broken", guard: "continue" },
  });
  assert.equal(answer.isError, true);
  assert.match(answer.text, /approval-gate did not answer/u);
  assert.deepEqual(calls, []);
});

test("a view-only function whose build says nothing of its callers is never offered", () => {
  const offer = offerOf("old", [
    // A page-only function of a worker built before callers reached the metadata.
    { function_id: "old::remove", metadata: { ui: { visibility: ["app"] } } },
    // The same, saying it: a view calls it.
    {
      function_id: "old::shout",
      metadata: { callers: "any", ui: { visibility: ["app"] } },
    },
    // Open to the model and views, saying nothing: offered, as before.
    { function_id: "old::greet", metadata: { ui: {} } },
  ]);
  assert.deepEqual([...offer.tools.keys()].toSorted(), [
    "old__greet",
    "old__shout",
  ]);
  assert.match(
    offer.left.join("\n"),
    /old::remove: never offered, visibility \["app"\] without callers/u
  );
});

const padTool = (reader: string) => ({
  function_id: "pad::draw",
  metadata: {
    callers: "any",
    ui: { resourceUri: "ui://pad/pad.html" },
    ui_read: reader,
  },
});

test("a view whose reader is page-only, returns a credential or is private is offered without the view", () => {
  const readers = [
    { function_id: "pad::page", metadata: { callers: "app", internal: true } },
    {
      function_id: "pad::key",
      metadata: { internal: true, returns_credential: "the pad's owner" },
    },
    { function_id: "pad::hidden", metadata: {}, private: true },
  ];
  for (const reader of readers) {
    const offer = offerOf("pad", [padTool(reader.function_id), reader]);
    assert.equal(
      offer.tools.get("pad__draw")?.view,
      undefined,
      reader.function_id
    );
  }
  const fine = { function_id: "pad::ui-read", metadata: { internal: true } };
  const offer = offerOf("pad", [padTool(fine.function_id), fine]);
  assert.deepEqual(offer.tools.get("pad__draw")?.view, {
    reader: "pad::ui-read",
    uri: "ui://pad/pad.html",
  });
});
