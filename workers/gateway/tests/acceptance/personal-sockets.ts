// Check the turn records and spans from a real worker against a loopback Responses peer.
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";

import { Option, Schema } from "effect";
import { WebSocket, WebSocketServer } from "ws";

import { freePort, poll } from "../../../../scripts/engine-process.ts";
import { repoRoot } from "../../../../scripts/scratch-engine.ts";
import { Turn } from "../../src/turn-contract.ts";
import {
  append,
  created,
  createMessage,
  ending,
  interrupt,
  interruptHttpTurn,
  interrupted,
  recoverOnSocket,
  rejected,
  rejectedDuringTurn,
  relay,
  warmup,
} from "../responses-peer.ts";
import { checkCanaries, marker } from "./privacy.ts";
import { origin } from "./provider.ts";
import { launch, scratch } from "./scratch.ts";

const expectedTurns = [
  "30/4",
  "12/7",
  "19/8",
  "101 client-gone",
  "3/1",
  "8/5",
  "101 client-gone",
  "10/7",
  "101 upstream-failed",
  "9/6",
  "429 upstream-failed",
];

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
    refused: marker(),
    prompt: marker(),
    reply: marker(),
    session: marker(),
  };
  const box = marker();
  const upstream = new WebSocketServer({
    host: "127.0.0.1",
    port: proxy,
    perMessageDeflate: true,
    verifyClient: (info, accept) => {
      accept(
        info.req.headers.authorization === `Bearer ${canaries.key}`,
        429,
        "Too Many Requests"
      );
    },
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
  const open = (key: string) =>
    new WebSocket(`ws://127.0.0.1:${door}/v1/responses`, {
      headers: {
        authorization: `Bearer ${key}`,
        "session-id": canaries.session,
        "x-signalbox-priority": "low",
        "x-signalbox-box": box,
      },
    });
  const client = open(canaries.key);
  scope.defer(() => {
    client.terminate();
  });
  await once(client, "open", { signal });
  const connection: unknown[] = await connected;
  const [peer] = connection;
  assert.ok(peer instanceof WebSocket);
  const answer = async (
    id: string,
    input: number,
    output: number,
    text?: string
  ) => {
    await relay(peer, client, created(id));
    await relay(peer, client, ending(id, input, output, text));
  };
  await relay(client, peer, warmup);
  await answer("resp_prewarm_1", 0, 0);
  await relay(client, peer, createMessage(canaries.prompt));
  await answer("one", 30, 4, canaries.reply);
  await relay(client, peer, interrupt("one"));
  await relay(client, peer, createMessage(canaries.prompt, "one"));
  await relay(
    peer,
    client,
    rejected("no active upstream websocket for response.interrupt")
  );
  await answer("two", 12, 7, canaries.reply);
  await relay(client, peer, append);
  await answer("three", 19, 8, canaries.reply);
  await relay(client, peer, createMessage(canaries.prompt, "three"));
  await relay(peer, client, created("four"));
  await relay(client, peer, interrupt("four"));
  await relay(peer, client, interrupted("four"));
  const peers = { client, upstream: peer };
  await rejectedDuringTurn(peers);
  await interruptHttpTurn(peers);
  await recoverOnSocket(peers);
  client.close();
  await once(peer, "close", { signal });
  await assert.rejects(
    once(open(canaries.refused), "open", { signal }),
    /Unexpected server response: 429/u
  );
  const records = await poll(
    () => {
      const lines = engine.read("logs");
      return lines.filter((line) =>
        line.includes('"iii.function":"gateway::turn"')
      ).length === expectedTurns.length
        ? lines
        : undefined;
    },
    250,
    Date.now() + 10_000
  );
  assert.ok(records, "Expected every turn record before stopping");
  await gateway.stop();

  const spans = await poll(
    () => {
      const lines = engine.read("spans");
      return lines.filter((line) =>
        line.includes('"name":"call gateway::turn"')
      ).length === expectedTurns.length
        ? lines
        : undefined;
    },
    250,
    Date.now() + 10_000
  );
  assert.ok(spans, "Expected one span per turn");
  checkCanaries("engine spans", spans.join("\n"), { ...canaries, box });
  const logs = engine.read("logs");
  // The box may occur only on the turns and the preparation.
  checkCanaries("engine logs", logs.join("\n"), canaries);
  checkCanaries("worker", gateway.output(), canaries);
  assert.equal(logs.join("\n").split(box).length - 1, expectedTurns.length + 1);
  const events = logs.flatMap((line) => Option.toArray(readEvent(line)));
  assert.equal(events.length, expectedTurns.length + 1);
  const usage = events
    .map(({ body: { action, gateway: event } }) => {
      const facts = action === "gateway::turn" ? event.turn : event.preparation;
      assert.ok(facts);
      assert.equal(facts.transport, "websocket");
      assert.equal(facts.websocket, true);
      assert.equal(facts.priority, "low");
      assert.equal(facts.box, box);
      if (facts.outcome !== "completed") {
        assert.equal(facts.tokens, undefined);
        assert.equal(facts.model, undefined);
        return `${action} ${facts.status} ${facts.outcome}`;
      }
      assert.equal(facts.model, "test-model");
      return `${action} ${facts.tokens?.input}/${facts.tokens?.output}`;
    })
    .toSorted();
  assert.deepEqual(usage, [
    "gateway.preparation 0/0",
    ...expectedTurns.toSorted().map((turn) => `gateway::turn ${turn}`),
  ]);
};

await run();
process.stdout.write(
  `WebSocket acceptance passed. One preparation and ${expectedTurns.length} turn records including queued creates, interrupts, recovery and a 429. No private data in spans.\n`
);
