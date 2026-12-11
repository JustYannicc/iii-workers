// WorkflowProxy.toHttpApiGroup and WorkflowProxyServer.layerHttpApi served through
// iii-effect-adapters' http-api adapter on this engine: each operation is an iii function the http
// worker calls (no engine; the calls carry the payload the http worker sends).
import assert from "node:assert/strict";
import { test } from "node:test";

import { Layer, Schema } from "effect";
import { HttpApi } from "effect/http-api";
import {
  DurableDeferred,
  WorkflowProxy,
  WorkflowProxyServer,
} from "effect/workflow";
import { call, defineFunction, memoryState } from "iii-effect";
// The adapter, from the package that owns it.
import {
  httpApiRoutes,
  HttpReply,
  HttpRequest,
  serveHttpApi,
} from "iii-effect-adapters/http-api";
import { InputStream } from "iii-sdk";

import { attention, boot, count, keysIn, ran, until } from "./harness.ts";
import { Approval, Order, OrderLive } from "./workflows.ts";

class Api extends HttpApi.make("shop").add(
  WorkflowProxy.toHttpApiGroup("workflows", [Order])
) {}

const ProxyLive = serveHttpApi(Api, { prefix: "shop" }).pipe(
  Layer.provide(WorkflowProxyServer.layerHttpApi(Api, "workflows", [Order])),
  Layer.provideMerge(OrderLive),
  Layer.orDie
);

const endpoint = (id: string) =>
  defineFunction({
    description: "",
    id,
    input: HttpRequest,
    output: HttpReply,
  });

/** A JSON POST as the http worker hands it to the route's function. */
const post = (path: string, body: Schema.Json): typeof HttpRequest.Type => {
  const bytes = JSON.stringify(body);
  return {
    body,
    headers: {
      "content-length": String(bytes.length),
      "content-type": "application/json",
      host: "127.0.0.1:3111",
    },
    method: "POST",
    path,
    path_params: {},
    query_params: {},
    request_body: InputStream.from(bytes),
  };
};

await test("WorkflowProxy's HttpApi group served through the http adapter: one iii function per operation", () => {
  assert.deepEqual(
    httpApiRoutes(Api, { prefix: "shop" }).map(({ id, method, path }) => ({
      id,
      method,
      path,
    })),
    [
      { id: "shop::workflows-order", method: "POST", path: "/order" },
      {
        id: "shop::workflows-order-discard",
        method: "POST",
        path: "/order/discard",
      },
      {
        id: "shop::workflows-order-resume",
        method: "POST",
        path: "/order/resume",
      },
    ]
  );
});

await test("WorkflowProxy over HTTP: discard starts, the plain call waits for the result, resume answers", async () => {
  ran.clear();
  const state = memoryState();
  const worker = await boot(ProxyLive, { state });
  const started = await worker.run(
    call(
      endpoint("shop::workflows-order-discard"),
      post("/order/discard", { id: "h1" })
    )
  );
  assert.equal(started?.status_code, 200);
  const executionId = Schema.decodeUnknownSync(Schema.String)(
    JSON.parse(started?.body ?? "")
  );
  assert.equal(executionId, await worker.run(Order.executionId({ id: "h1" })));
  await until(
    "the run to park on its approval",
    () => count("charge") === 1 && keysIn(state, attention).length === 0
  );

  const token = DurableDeferred.tokenFromExecutionId(Approval, {
    executionId,
    workflow: Order,
  });
  await worker.run(DurableDeferred.succeed(Approval, { token, value: "ada" }));
  const result = await worker.run(
    call(endpoint("shop::workflows-order"), post("/order", { id: "h1" }))
  );
  assert.equal(result?.status_code, 200);
  assert.equal(
    JSON.parse(result?.body ?? ""),
    "h1: charged 42, approved by ada"
  );

  const resumed = await worker.run(
    call(
      endpoint("shop::workflows-order-resume"),
      post("/order/resume", { executionId })
    )
  );
  assert.ok((resumed?.status_code ?? 500) < 300);
  assert.equal(count("charge"), 1);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await worker.close();
});

await test("WorkflowProxy over HTTP: a payload the workflow's schema refuses is the API's 400", async () => {
  const worker = await boot(ProxyLive, { state: memoryState() });
  const refused = await worker.run(
    call(
      endpoint("shop::workflows-order-discard"),
      post("/order/discard", { id: 7 })
    )
  );
  assert.equal(refused?.status_code, 400);
  await worker.close();
});
