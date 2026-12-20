// Check the turn records and spans from a real worker against a loopback Responses peer.
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";

import { Option, Schema } from "effect";
import { WebSocket, WebSocketServer } from "ws";

import { freePort, poll } from "../../../../scripts/engine-process.ts";
import { repoRoot } from "../../../../scripts/scratch-engine.ts";
import { Turn } from "../../src/turn-contract.ts";
import { checkCanaries, marker } from "./privacy.ts";
import { origin } from "./provider.ts";
import { launch, scratch } from "./scratch.ts";

const readEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      body: Schema.fromJsonString(
        Schema.Struct({
          action: Schema.Literals(["gateway::turn", "gateway.preparation"]),
          gateway: Schema.Struct({
            turn: Schema.optionalKey(Turn),
            preparation: Schema.optionalKey(Turn),
          }),
        })
      ),
    })
  )
);

const run = async () => {
  await using scope = new AsyncDisposableStack();
  const proxy = await freePort([]);
  const door = await freePort([proxy]);
  const url = origin(proxy);
  const engine = await scratch(scope, {
    listen: `127.0.0.1:${door}`,
    capacitySampleMinutes: 0,
    instances: [{ name: "test", url, managementKey: "secret://UNUSED" }],
  });
  const canaries = {
    key: marker(),
    prompt: marker(),
    reply: marker(),
    session: marker(),
  };
  const box = marker();
  const upstream = new WebSocketServer({
    host: "127.0.0.1",
    port: proxy,
    perMessageDeflate: true,
  });
  scope.defer(() => {
    for (const peer of upstream.clients) {
      peer.terminate();
    }
    upstream.close();
  });
  await once(upstream, "listening");
  const gateway = await launch(
    scope,
    engine,
    "gateway",
    door,
    process.execPath,
    [path.join(repoRoot, "workers/gateway/src/index.ts")],
    {
      GATEWAY_DATA_DIR: engine.cwd,
      GATEWAY_INSTANCES: JSON.stringify({ test: { trafficOrigin: url } }),
      III_URL: engine.url,
    }
  );
  const signal = AbortSignal.timeout(10_000);
  const connected = once(upstream, "connection", { signal });
  const client = new WebSocket(`ws://127.0.0.1:${door}/v1/responses`, {
    headers: {
      authorization: `Bearer ${canaries.key}`,
      "session-id": canaries.session,
      "x-signalbox-priority": "low",
      "x-signalbox-box": box,
    },
  });
  scope.defer(() => {
    client.terminate();
  });
  await once(client, "open", { signal });
  const peers: unknown[] = await connected;
  const [peer] = peers;
  assert.ok(peer instanceof WebSocket);
  const answer = async (
    extra: { generate?: boolean; previous_response_id?: string },
    id: string,
    input: number,
    output: number
  ) => {
    client.send(
      JSON.stringify({
        type: "response.create",
        input: canaries.prompt,
        ...extra,
      })
    );
    await once(peer, "message", { signal });
    peer.send(
      JSON.stringify({
        type: "response.completed",
        response: {
          id,
          model: "synthetic",
          output: [{ text: canaries.reply }],
          usage: { input_tokens: input, output_tokens: output },
        },
      })
    );
    await once(client, "message", { signal });
  };
  await answer({ generate: false }, "warm", 0, 0);
  await answer({}, "one", 30, 4);
  await answer({ previous_response_id: "one" }, "two", 12, 7);
  client.close();
  await once(peer, "close", { signal });
  await gateway.stop();

  const spans = await poll(
    () => {
      const lines = engine.read("spans");
      return lines.filter((line) =>
        line.includes('"name":"call gateway::turn"')
      ).length === 2
        ? lines
        : undefined;
    },
    250,
    Date.now() + 10_000
  );
  assert.ok(spans, "Expected two turn spans");
  checkCanaries("engine spans", spans.join("\n"), { ...canaries, box });
  const logs = engine.read("logs");
  // The box may occur only in the three recorded fields.
  checkCanaries("engine logs", logs.join("\n"), canaries);
  checkCanaries("worker", gateway.output(), canaries);
  assert.equal(logs.join("\n").split(box).length - 1, 3);
  const events = logs.flatMap((line) => Option.toArray(readEvent(line)));
  assert.equal(events.length, 3);
  const usage = events
    .map(({ body: { action, gateway: event } }) => {
      const facts = action === "gateway::turn" ? event.turn : event.preparation;
      assert.ok(facts);
      assert.equal(facts.transport, "websocket");
      assert.equal(facts.websocket, true);
      assert.equal(facts.priority, "low");
      assert.equal(facts.model, "synthetic");
      assert.equal(facts.outcome, "completed");
      assert.equal(facts.box, box);
      return `${action} ${facts.tokens?.input}/${facts.tokens?.output}`;
    })
    .toSorted();
  assert.deepEqual(usage, [
    "gateway.preparation 0/0",
    "gateway::turn 12/7",
    "gateway::turn 30/4",
  ]);
};

await run();
process.stdout.write(
  "WebSocket acceptance passed. One preparation, two turns, no private data in spans.\n"
);
