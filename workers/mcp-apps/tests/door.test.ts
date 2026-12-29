// The door on a test worker: stand-ins for the engine's function listing and for two apps, and
// MCP requests sent the way iii's http worker hands them over.
import assert from "node:assert/strict";

import { preCall } from "agent-guard/contracts";
import { Clock, ConfigProvider, Duration, Effect, Layer, Schema } from "effect";
import { createLogger } from "evlog";
import type { WideEvent } from "evlog";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import { test } from "vitest";

import { admit, NEEDS_A_PERSON } from "../src/admit.ts";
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
// Their view-only functions say who calls them (callers), as every build since that mark does.
const LISTING: Record<string, readonly ListedFunction[]> = {
  shop: [
    {
      description: "Greets.",
      function_id: "shop::greet",
      metadata: {
        read_only: true,
        title: "Greet someone",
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
    {
      function_id: "shop::linger",
      metadata: {
        callers: "any",
        read_only: true,
        ui: { visibility: ["app"] },
      },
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
      function_id: "shop::pay",
      metadata: { on_behalf: "spends", ui: { visibility: ["model", "app"] } },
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

/** How long the stand-ins take, in milliseconds; a test that slows one puts it back. */
const delays = { gate: 0, guard: 0, linger: 0, reader: 0 };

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

/** A change whose answer takes no more than a short text. */
const rename = defineFunction({
  ...fn("shop::rename"),
  output: Schema.Struct({
    message: Schema.String.check(Schema.isMaxLength(40)),
  }),
});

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
  implement(rename, ({ message }) =>
    Effect.sync(() => {
      calls.push(rename.id);
      return { message };
    })
  ),
  implement(fn("shop::linger"), ({ message }) =>
    Effect.sleep(Duration.millis(delays.linger)).pipe(
      Effect.andThen(
        Effect.sync(() => {
          calls.push("shop::linger");
          return { message };
        })
      )
    )
  ),
  echo("shop::pay"),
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
      Effect.as(Effect.sleep(Duration.millis(delays.reader)), {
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
 * How agent-guard and approval-gate's probe answer in a test: `absent` registers no function,
 * `broken` fails, `shapeless` answers without a verdict, and any other verdict is passed on.
 */
interface Hooks {
  readonly guard: "continue" | "deny" | "absent";
  readonly gate:
    | "allow"
    | "deny"
    | "needs_approval"
    | "maybe"
    | "marked"
    | "absent"
    | "broken"
    | "verdictless";
}
const ANSWERING: Hooks = { gate: "allow", guard: "continue" };

/** Text that agent-guard and the gate put in their reasons, which the door must never repeat. */
const MARKER = "MARKER-7f3c";

/** What the hooks were asked, and anything the door asked of approval-gate, in order. */
const asked: { readonly id: string; readonly payload: unknown }[] = [];

/** approval-gate's probe as a stand-in: it answers any shape a test asks for. */
const evaluateStandIn = defineFunction({
  description: "approval-gate's probe, standing in.",
  id: "approval::evaluate",
  input: Schema.Record(Schema.String, Schema.Json),
  output: Schema.Record(Schema.String, Schema.Json),
});

/** approval-gate's functions that write a pending record or decide one: never to be called. */
const pendingWriters = ["approval::gate", "approval::resolve"].map((id) =>
  defineFunction({
    description: id,
    id,
    input: Schema.Unknown,
    output: Schema.Record(Schema.String, Schema.Json),
  })
);

const hookStandIns = (hooks: Hooks) => {
  const guard = implement(preCall, (input) =>
    Effect.gen(function* standInGuard() {
      asked.push({ id: preCall.id, payload: input });
      yield* Effect.sleep(Duration.millis(delays.guard));
      return hooks.guard === "deny"
        ? {
            decision: "deny" as const,
            reason: `${MARKER} shop is not for agents here`,
          }
        : { decision: "continue" as const };
    })
  );
  const gate = implement(evaluateStandIn, (input) =>
    Effect.gen(function* standInProbe() {
      asked.push({ id: evaluateStandIn.id, payload: input });
      yield* Effect.sleep(Duration.millis(delays.gate));
      if (hooks.gate === "broken") {
        return yield* Effect.die(new Error(`${MARKER} the gate broke`));
      }
      if (hooks.gate === "verdictless") {
        return { reason: `${MARKER} no verdict` };
      }
      return {
        reason: `${MARKER} a rule says ${hooks.gate}`,
        // A verdict that is itself someone's text: never repeated, only named "unrecognised".
        verdict: hooks.gate === "marked" ? `${MARKER} allow` : hooks.gate,
      };
    })
  );
  const writers = pendingWriters.map((writer) =>
    implement(writer, (input) =>
      Effect.sync(() => {
        asked.push({ id: writer.id, payload: input });
        return { decision: "continue" };
      })
    )
  );
  return [
    ...(hooks.guard === "absent" ? [] : [guard]),
    ...(hooks.gate === "absent" ? [] : [gate]),
    ...writers,
  ];
};

/** A test that does not read the wide events. */
const ignoreEvent = (_event: WideEvent) => {
  // Nothing to keep.
};

const door = (
  closedApps: readonly string[] = [],
  options: {
    readonly openServers?: readonly string[];
    readonly caller?: { readonly worker: string; readonly function?: string };
    readonly env?: Readonly<Record<string, string>>;
    readonly hooks?: Hooks;
    readonly callTimeoutSeconds?: number;
    readonly onEvent?: (event: WideEvent) => void;
  } = {}
) =>
  Layer.mergeAll(
    serve(mcpLive),
    serve(...hookStandIns(options.hooks ?? ANSWERING)),
    engine
  ).pipe(
    // The door's environment, as whoever runs the engine gives it; empty unless a test says.
    Layer.provide(
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: options.env ?? {} }))
    ),
    Layer.provide(
      settings.of({
        callTimeoutSeconds: options.callTimeoutSeconds ?? 5,
        closedApps,
        hookTimeoutSeconds: 5,
        mcpClient: "mcp-client",
        openServers: options.openServers ?? ["board"],
        origins: ["http://127.0.0.1:8418"],
      })
    ),
    Layer.provideMerge(
      testLayer({
        caller: options.caller ?? HTTP,
        name: "mcp-apps",
        onEvent: options.onEvent ?? ignoreEvent,
      })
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
    onEvent?: (event: WideEvent) => void;
    /** What to wait for before the door's test worker closes, such as its wide event. */
    until?: () => boolean;
  } = {}
) => {
  const { until } = options;
  const answer = await Effect.runPromise(
    call(mcp, {
      body: Schema.decodeUnknownSync(Schema.Json)(body ?? null),
      headers: options.headers ?? {},
      method: "POST",
      path: "/mcp/:app",
      path_params: { app },
      query_params: {},
    }).pipe(
      Effect.tap(() =>
        until === undefined
          ? Effect.void
          : waitFor("what the test waits for", until)
      ),
      Effect.provide(
        door(options.closed, {
          caller: options.caller ?? HTTP,
          callTimeoutSeconds: options.callTimeoutSeconds ?? 5,
          env: options.env ?? {},
          hooks: options.hooks ?? ANSWERING,
          onEvent: options.onEvent ?? ignoreEvent,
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
    title: Schema.String,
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
      ["shop__linger", { ui: { visibility: ["app"] } }],
    ]
  );
  assert.deepEqual(tools[0]?.annotations, { readOnlyHint: true });
  // The function's title, or its id when it has none.
  assert.deepEqual(
    tools.slice(0, 2).map((tool) => tool.title),
    ["Greet someone", "shop::shout"]
  );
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
  assert.match(offer.left.join("\n"), /no reader mcp::board::ui::read/u);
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

test("a failing function answers isError with its id and the failure's code, never what it said", async () => {
  const { result } = await rpc("shop", "tools/call", {
    arguments: { message: 42 },
    name: "shop__greet",
  });
  assert.equal(result?.isError, true);
  assert.deepEqual(result?.content, [
    { text: "shop::greet did not answer (invalid_input).", type: "text" },
  ]);
});

test("a typed failure answers isError with its tag only, never its fields", async () => {
  const { result } = await rpc("shop", "tools/call", {
    arguments: { message: "x" },
    name: "shop__refuse",
  });
  assert.equal(result?.isError, true);
  assert.deepEqual(result?.content, [
    { text: "shop::refuse did not answer (Refused).", type: "text" },
  ]);
});

test("a change that ran and could not write its answer is told apart from one that did not answer", async () => {
  const before = calls.length;
  const { result } = await rpc("shop", "tools/call", {
    arguments: { message: "a name".repeat(20) },
    name: "shop__rename",
  });
  assert.deepEqual(calls.slice(before), ["shop::rename"]);
  assert.equal(result?.isError, true);
  assert.deepEqual(result?.content, [
    {
      text: "shop::rename ran, but its answer could not be written (answer_unwritten): what it was asked to do may be done, so look before calling it again.",
      type: "text",
    },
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
    "shop::pay",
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

test("each call asks agent-guard, then approval-gate's probe, under the door's own session and a call id of its own", async () => {
  asked.length = 0;
  const answer = await callTool("shop__shout");
  assert.equal(answer.isError, false);
  assert.deepEqual(
    asked.map(({ id }) => id),
    ["agent-guard::pre-call", "approval::evaluate"]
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
  assert.deepEqual(guard.call, {
    function_id: "shop::shout",
    namespace: "default",
  });
  assert.match(guard.session_id, /^mcp-apps:[0-9a-f-]{36}$/u);
  // With the door's connection beside it, which the engine writes into every payload.
  const { _caller_worker_id: connection, ...probe } = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Json)
  )(asked[1]?.payload);
  assert.notEqual(connection, undefined);
  assert.deepEqual(probe, {
    arguments: { message: "hi" },
    exact: true,
    function_id: "shop::shout",
    implicit_namespace: "default",
    namespace: "default",
    session_id: guard.session_id,
  });
});

test("agent-guard's deny refuses the call without asking the gate; the function never runs", async () => {
  calls.length = 0;
  asked.length = 0;
  const answer = await callTool("shop__shout", {
    hooks: { gate: "allow", guard: "deny" },
  });
  assert.equal(answer.isError, true);
  assert.match(answer.text, /Refused by agent-guard/u);
  assert.deepEqual(
    asked.map(({ id }) => id),
    ["agent-guard::pre-call"]
  );
  assert.deepEqual(calls, []);
});

test("with no agent-guard to answer, every call is refused, a read-only one too", async () => {
  calls.length = 0;
  const answer = await callTool("shop__shout", {
    hooks: { gate: "allow", guard: "absent" },
  });
  assert.equal(answer.isError, true);
  assert.match(
    answer.text,
    /agent-guard did not answer \(function_not_found\)/u
  );
  assert.deepEqual(calls, []);
});

test("with no approval-gate running, every call is refused, a read-only one too", async () => {
  calls.length = 0;
  const hooks: Hooks = { gate: "absent", guard: "continue" };
  const [read, write] = await Promise.all([
    callTool("shop__shout", { hooks }),
    callTool("shop__rename", { hooks }),
  ]);
  for (const answer of [read, write]) {
    assert.equal(answer.isError, true);
    assert.match(
      answer.text,
      /approval-gate did not answer \(function_not_found\)/u
    );
  }
  assert.deepEqual(calls, []);
});

test("only the probe's allow runs a call: deny, needs_approval, any other verdict, no verdict and a failure refuse", async () => {
  const refusing: readonly (readonly [Hooks["gate"], string])[] = [
    ["broken", "approval-gate did not answer (invocation_failed)"],
    ["deny", "Refused by approval-gate"],
    ["maybe", NEEDS_A_PERSON],
    ["needs_approval", NEEDS_A_PERSON],
    ["verdictless", "approval-gate did not answer ("],
  ];
  calls.length = 0;
  const answers = await Promise.all(
    refusing.map(
      async ([gate]) =>
        await callTool("shop__rename", { hooks: { gate, guard: "continue" } })
    )
  );
  for (const [index, [gate, expected]] of refusing.entries()) {
    const answer = answers[index];
    assert.equal(answer?.isError, true, gate);
    assert.ok(answer?.text.includes(expected), `${gate}: ${answer?.text}`);
  }
  assert.deepEqual(calls, []);
  const allowed = await callTool("shop__rename");
  assert.equal(allowed.isError, false, allowed.text);
  assert.deepEqual(calls, ["shop::rename"]);
});

test("resources/read goes through the same checks: a guard deny or a missing gate refuses the read", async () => {
  const read = { uri: "ui://shop/greet.html" };
  asked.length = 0;
  const fine = await rpc("shop", "resources/read", read);
  assert.ok(fine.result !== undefined);
  assert.deepEqual(
    asked.map(({ id, payload }) => [id, JSON.stringify(payload)]),
    [
      [
        "agent-guard::pre-call",
        JSON.stringify(
          Schema.decodeUnknownSync(
            Schema.Struct({
              call: Schema.Struct({
                function_id: Schema.String,
                namespace: Schema.String,
              }),
              session_id: Schema.String,
            })
          )(asked[0]?.payload)
        ),
      ],
      ["approval::evaluate", JSON.stringify(asked[1]?.payload)],
    ]
  );
  assert.match(JSON.stringify(asked[0]?.payload), /"shop::ui-read"/u);
  assert.match(
    JSON.stringify(asked[1]?.payload),
    /"arguments":\{"uri":"ui:\/\/shop\/greet.html"\}/u
  );
  const denied = await rpc("shop", "resources/read", read, {
    hooks: { gate: "allow", guard: "deny" },
  });
  assert.equal(denied.result, undefined);
  assert.match(denied.error?.message ?? "", /Refused by agent-guard/u);
  const ungated = await rpc(
    "mcp::board",
    "resources/read",
    {
      uri: "ui://board/app.html",
    },
    { hooks: { gate: "absent", guard: "continue" } }
  );
  assert.equal(ungated.result, undefined);
  assert.match(ungated.error?.message ?? "", /approval-gate did not answer/u);
  const needs = await rpc("shop", "resources/read", read, {
    hooks: { gate: "needs_approval", guard: "continue" },
  });
  assert.ok((needs.error?.message ?? "").includes(NEEDS_A_PERSON));
});

test("an MCP server's tool goes through the same checks", async () => {
  const { result } = await rpc(
    "mcp::board",
    "tools/call",
    { arguments: {}, name: "draw_board" },
    { hooks: { gate: "deny", guard: "continue" } }
  );
  assert.equal(result?.isError, true);
  assert.match(JSON.stringify(result?.content), /Refused by approval-gate/u);
});

test("a slow guard eats the request's time: the call is refused and never starts, the gate never asked", async () => {
  calls.length = 0;
  asked.length = 0;
  delays.guard = 1500;
  const answer = await callTool("shop__shout", {
    callTimeoutSeconds: 1,
  }).finally(() => {
    delays.guard = 0;
  });
  assert.equal(answer.isError, true);
  assert.match(
    answer.text,
    /this request's 1s ran out before the call could start/u
  );
  assert.deepEqual(
    asked.map(({ id }) => id),
    ["agent-guard::pre-call"]
  );
  assert.deepEqual(calls, []);
});

test.each(["guard", "gate"] as const)(
  "the time a slow %s used up is what the refusal names, also when the clock still shows some left",
  async (hook) => {
    calls.length = 0;
    delays[hook] = 1000;
    // It stands still, so it never reaches the deadline a timer ran into: the most a timer can be early.
    const decided = await Effect.runPromise(
      Effect.gen(function* standingStill() {
        const real = yield* Clock.Clock;
        const now = yield* Clock.currentTimeMillis;
        return yield* admit(
          "shop::shout",
          { message: "m" },
          {
            budget: Duration.seconds(1),
            deadline: now + 100,
            hook: Duration.seconds(5),
            session: "mcp-apps:still",
          }
        ).pipe(
          Effect.provideService(Clock.Clock, {
            currentTimeMillis: Effect.succeed(now),
            currentTimeMillisUnsafe: () => now,
            currentTimeNanos: real.currentTimeNanos,
            currentTimeNanosUnsafe: () => real.currentTimeNanosUnsafe(),
            monotonicTimeNanos: real.monotonicTimeNanos,
            monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
            sleep: (duration) => real.sleep(duration),
          })
        );
      }).pipe(
        Effect.provideService(EvlogLogger, createLogger()),
        Effect.provide(door())
      )
    ).finally(() => {
      delays[hook] = 0;
    });
    assert.equal(decided._tag, "refused");
    assert.match(
      decided._tag === "refused" ? decided.text : "",
      /this request's 1s ran out before the call could start/u
    );
    assert.deepEqual(calls, []);
  }
);

test("the function gets only the request's time left, not a fresh budget", async () => {
  calls.length = 0;
  delays.guard = 500;
  delays.linger = 700;
  // Given its own second after the guard, it would answer at about 1.2 s.
  const answer = await callTool("shop__linger", {
    callTimeoutSeconds: 1,
  }).finally(() => {
    delays.guard = 0;
    delays.linger = 0;
  });
  assert.equal(answer.isError, true, answer.text);
  assert.match(answer.text, /shop::linger did not answer \(TIMEOUT\)/u);
});

test("the messages of one batch share the request's deadline", async () => {
  calls.length = 0;
  delays.linger = 600;
  // Four run at once and take 0.6 s; the fifth starts then, with 0.4 s of the second left.
  const { body } = await post(
    "shop",
    Array.from({ length: 5 }, (_, index) => ({
      id: index + 1,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: { message: "m" }, name: "shop__linger" },
    })),
    { callTimeoutSeconds: 1 }
  ).finally(() => {
    delays.linger = 0;
  });
  const answers = Schema.decodeUnknownSync(Schema.Array(Answer))(body);
  assert.deepEqual(
    answers.map(({ result }) => result?.isError === true),
    [false, false, false, false, true]
  );
});

test("no reason from agent-guard or approval-gate reaches the answer or the wide event", async () => {
  const cases: readonly Hooks[] = [
    { gate: "allow", guard: "deny" },
    { gate: "deny", guard: "continue" },
    { gate: "needs_approval", guard: "continue" },
    { gate: "broken", guard: "continue" },
    { gate: "marked", guard: "continue" },
  ];
  const runOne = async (hooks: Hooks) => {
    const events: WideEvent[] = [];
    // The door's own event: the stand-ins' events are theirs, and say what they like.
    const doorEvents = () => events.filter((event) => event.door !== undefined);
    const answer = await callTool("shop__rename", {
      hooks,
      onEvent: (event) => {
        events.push(event);
      },
      until: () => doorEvents().length > 0,
    });
    return { answer, doorEvents: doorEvents(), hooks };
  };
  // One at a time (Effect.all is sequential): evlog's drain is the process's, so test workers
  // at once would share it.
  const runs = await Effect.runPromise(
    Effect.all(
      cases.map((hooks) => Effect.promise(async () => await runOne(hooks)))
    )
  );
  for (const { answer, doorEvents, hooks } of runs) {
    assert.equal(answer.isError, true);
    assert.ok(!answer.text.includes(MARKER), answer.text);
    assert.equal(doorEvents.length, 1, JSON.stringify(hooks));
    assert.ok(
      !JSON.stringify(doorEvents).includes(MARKER),
      JSON.stringify(hooks)
    );
    assert.match(JSON.stringify(doorEvents), /"refused":"/u);
  }
});

test("nothing is ever put on a person's pending list: neither approval::gate nor approval::resolve is called", async () => {
  asked.length = 0;
  const verdicts = ["allow", "deny", "needs_approval", "maybe"] as const;
  await Promise.all(
    verdicts.flatMap((gate) => [
      callTool("shop__rename", { hooks: { gate, guard: "continue" } }),
      rpc(
        "shop",
        "resources/read",
        { uri: "ui://shop/greet.html" },
        {
          hooks: { gate, guard: "continue" },
        }
      ),
    ])
  );
  assert.ok(asked.length > 0);
  assert.deepEqual(
    asked.filter(
      ({ id }) => id === "approval::gate" || id === "approval::resolve"
    ),
    []
  );
});

test("a function marked to need a person's approval of each call is never offered", async () => {
  const { result } = await rpc("shop", "tools/list");
  const names = Schema.decodeUnknownSync(Tools)(result?.tools).map(
    (tool) => tool.name
  );
  assert.ok(!names.includes("shop__pay"));
  const unknown = await rpc("shop", "tools/call", {
    arguments: { message: "x" },
    name: "shop__pay",
  });
  assert.equal(unknown.error?.code, -32_602);
  for (const mark of [
    "spends",
    "sends",
    "acts_physically",
    "deletes_for_good",
    "administers",
  ]) {
    const offer = offerOf("pay", [
      {
        function_id: "pay::it",
        metadata: { callers: "any", on_behalf: mark, ui: {} },
      },
    ]);
    assert.equal(offer.tools.size, 0, mark);
    assert.match(offer.left.join("\n"), /needs a person's approval/u);
  }
  const offer = offerOf("pay", [
    {
      function_id: "pay::note",
      metadata: { callers: "any", on_behalf: "nobody_else", ui: {} },
    },
  ]);
  assert.equal(offer.tools.size, 1);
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

test("a view whose reader is not the app's own internal ui-read is offered without the view", () => {
  const readers = [
    // Not internal.
    { function_id: "pad::ui-read", metadata: {} },
    // Internal, but not the app's own reader.
    { function_id: "pad::draw-html", metadata: { internal: true } },
    // The right id, with a mark that needs a person's approval.
    {
      function_id: "pad::ui-read",
      metadata: { internal: true, on_behalf: "sends" },
    },
  ];
  for (const reader of readers) {
    const offer = offerOf("pad", [padTool(reader.function_id), reader]);
    assert.equal(
      offer.tools.get("pad__draw")?.view,
      undefined,
      JSON.stringify(reader)
    );
  }
  // Named, but not in the app's listing.
  const absent = offerOf("pad", [padTool("pad::ui-read")]);
  assert.equal(absent.tools.get("pad__draw")?.view, undefined);
});

test("an MCP server's view needs mcp-client's own internal reader of that server", () => {
  const draw = {
    function_id: "mcp::board::draw_board",
    metadata: {
      mcp: { server: "board", tool: "draw_board" },
      ui: { resourceUri: "ui://board/app.html" },
      ui_read: "mcp::board::ui::read",
    },
  };
  const readers = [
    { internal: true, mcp: { server: "board" } },
    { internal: true, mcp: { server: "other", views: true } },
    { mcp: { server: "board", views: true } },
    { internal: true, mcp: { server: "board", views: "yes" } },
  ];
  for (const metadata of readers) {
    const offer = offerOfServer("board", [
      draw,
      { function_id: "mcp::board::ui::read", metadata },
    ]);
    assert.equal(
      offer.tools.get("draw_board")?.view,
      undefined,
      JSON.stringify(metadata)
    );
  }
  const offer = offerOfServer("board", [
    draw,
    {
      function_id: "mcp::board::ui::read",
      metadata: { internal: true, mcp: { server: "board", views: true } },
    },
  ]);
  assert.deepEqual(offer.tools.get("draw_board")?.view, {
    reader: "mcp::board::ui::read",
    uri: "ui://board/app.html",
  });
});

test("a hook gets the shorter of its own limit and the request's time left", async () => {
  calls.length = 0;
  delays.guard = 3000;
  const started = Date.now();
  // The guard's own limit is 5 s; the request has 1 s, so the door stops waiting at about 1 s.
  const answer = await callTool("shop__shout", {
    callTimeoutSeconds: 1,
  }).finally(() => {
    delays.guard = 0;
  });
  assert.equal(answer.isError, true, answer.text);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
  assert.deepEqual(calls, []);
});

test("a view's reader gets only the request's time left, not a fresh budget", async () => {
  delays.guard = 500;
  delays.reader = 700;
  // Given its own second after the guard, the read would answer at about 1.2 s.
  const read = await rpc(
    "shop",
    "resources/read",
    { uri: "ui://shop/greet.html" },
    { callTimeoutSeconds: 1 }
  ).finally(() => {
    delays.guard = 0;
    delays.reader = 0;
  });
  assert.equal(read.result, undefined);
  assert.match(
    read.error?.message ?? "",
    /shop::ui-read did not answer \(TIMEOUT\)/u
  );
});
