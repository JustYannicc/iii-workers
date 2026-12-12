// The door on a test worker: stand-ins for the engine's function listing and for two apps, and
// MCP requests sent the way iii's http worker hands them over.
import assert from "node:assert/strict";
import { test } from "node:test";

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

import { mcp } from "../src/contracts.ts";
import { functionsInfo, functionsList } from "../src/engine.ts";
import type { ListedFunction } from "../src/engine.ts";
import { offerOfServer } from "../src/mcp-client.ts";
import { mcpLive } from "../src/mcp.ts";
import { offerOf } from "../src/offer.ts";
import { settings } from "../src/settings.ts";

const Message = Schema.Struct({ message: Schema.String });
const fn = (id: string) =>
  defineFunction({ description: id, id, input: Message, output: Message });

// Two apps as the engine lists them: shop with a view, a view-only helper, a function open to
// both that changes things, and one with no view; vault with a view-only function of its own.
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
      metadata: { read_only: true, ui: { visibility: ["app"] } },
    },
    {
      function_id: "shop::refuse",
      metadata: { read_only: true, ui: { visibility: ["app"] } },
    },
    {
      function_id: "shop::rename",
      metadata: { ui: { visibility: ["model", "app"] } },
    },
    { function_id: "shop::welcome", metadata: null },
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
      metadata: { ui: { visibility: ["app"] } },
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

const door = (
  closedApps: readonly string[] = [],
  options: {
    readonly openServers?: readonly string[];
    readonly caller?: { readonly worker: string; readonly function?: string };
    readonly env?: Readonly<Record<string, string>>;
  } = {}
) =>
  Layer.mergeAll(serve(mcpLive), engine).pipe(
    // The door's environment, as whoever runs the engine gives it; empty unless a test says.
    Layer.provide(
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: options.env ?? {} }))
    ),
    Layer.provide(
      settings.of({
        callTimeoutSeconds: 5,
        closedApps,
        mcpClient: "mcp-client",
        openServers: options.openServers ?? ["board"],
        origins: ["http://127.0.0.1:8418"],
      })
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
          env: options.env ?? {},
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
  params: Record<string, unknown> = {}
) => {
  const { body, status } = await post(app, {
    id: 1,
    jsonrpc: "2.0",
    method,
    params,
  });
  assert.equal(status, 200);
  return Schema.decodeUnknownSync(Answer)(body);
};

await test("the door answers the http worker only: another worker handing it a request passes as nobody's view", async () => {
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

await test("MCP_APPS_HTTP_WORKER names the worker the door answers, in place of http", async () => {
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

await test("the door run outside any invocation answers nobody: it fails closed", async () => {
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
              mcpClient: "mcp-client",
              openServers: [],
              origins: [],
            }),
            testLayer({ name: "mcp-apps" })
          )
        )
      )
  );
  assert.equal(answer?.status_code, 403);
});

await test("an app's address lists its functions with ui metadata, and only them", async () => {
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

await test("a call runs the app's function and answers its output as text and structured content", async () => {
  const { result } = await rpc("shop", "tools/call", {
    arguments: { message: "Hi" },
    name: "shop__shout",
  });
  assert.deepEqual(result, {
    content: [{ text: '{"message":"HI"}', type: "text" }],
    structuredContent: { message: "HI" },
  });
});

await test("an MCP server through mcp-client has an address of its own, with its tools under their own names", async () => {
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

await test("an MCP server's tool result passes through as the server sent it", async () => {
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

await test("an MCP server's view is read through its own reader, at the server's own address", async () => {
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

await test("another server's tools, and the server's own non-tools, are unknown at its address", async () => {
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

await test("mcp-client's servers are never offered together under its own name", async () => {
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

await test("an MCP server whose view has no reader of its own is offered without the view", () => {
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

await test("an MCP server has no address until a person opens it", async () => {
  const closed = await post(
    "mcp::board",
    { id: 1, jsonrpc: "2.0", method: "tools/list" },
    { openServers: [] }
  );
  assert.equal(closed.status, 404);
  assert.match(JSON.stringify(closed.body), /openServers/u);
});

await test("a view of one app cannot reach another app's function or view through its address", async () => {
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

await test("a function whose tool name would read back as another id is left out", () => {
  const offer = offerOf("shop", [
    { function_id: "shop::a__b", metadata: { ui: { visibility: ["app"] } } },
    { function_id: "shop_::c", metadata: { ui: { visibility: ["app"] } } },
  ]);
  assert.equal(offer.tools.size, 0);
  assert.equal(offer.left.length, 2);
});

await test("an empty batch is an invalid request", async () => {
  const { body, status } = await post("shop", []);
  assert.equal(status, 400);
  assert.deepEqual(body, {
    error: { code: -32_600, message: "Invalid Request" },
    id: null,
    jsonrpc: "2.0",
  });
});

await test("a view address that climbs out of the app's own is refused", () => {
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

await test("an app cannot claim another app's view address", () => {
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

await test("the views are resources, read through the app's ui_read function", async () => {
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

await test("initialize answers the protocol version asked for when it knows it", async () => {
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

await test("a notification gets 202 and no body; an unknown method an error", async () => {
  const note = await post("shop", {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.deepEqual(note, { body: undefined, status: 202 });
  const unknown = await rpc("shop", "sampling/createMessage");
  assert.equal(unknown.error?.code, -32_601);
});

await test("an app with nothing for the door, or a closed one, has no address", async () => {
  const shop = { id: 1, jsonrpc: "2.0", method: "initialize" };
  const nobody = await post("nobody", shop);
  assert.equal(nobody.status, 404);
  const closed = await post("shop", shop, {
    closed: ["shop"],
  });
  assert.equal(closed.status, 404);
});

await test("a browser page is let in only from a listed origin; a request with no origin is let in", async () => {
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

await test("a failing function answers isError with what it said", async () => {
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

await test("a typed failure answers isError with its tag and fields", async () => {
  const { result } = await rpc("shop", "tools/call", {
    arguments: { message: "x" },
    name: "shop__refuse",
  });
  assert.equal(result?.isError, true);
  assert.deepEqual(result?.content, [
    { text: 'Refused {"why":"never"}', type: "text" },
  ]);
});

await test("when the engine cannot be listed, each message says so", async () => {
  const { body, status } = await post("broken", [
    { id: 1, jsonrpc: "2.0", method: "tools/list" },
    { id: 2, jsonrpc: "2.0", method: "ping" },
  ]);
  assert.equal(status, 200);
  const answers = Schema.decodeUnknownSync(Schema.Array(Answer))(body);
  assert.equal(answers[0]?.error?.code, -32_603);
  assert.deepEqual(answers[1]?.result, {});
});

await test("a batch reads the app's functions from the engine once", async () => {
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
