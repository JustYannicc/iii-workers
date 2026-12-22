// Check the turn records and spans from a real worker against a loopback Responses peer.
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";

import { WebSocket, WebSocketServer } from "ws";

import { freePort, poll } from "../../../../scripts/engine-process.ts";
import { repoRoot } from "../../../../scripts/scratch-engine.ts";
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
import {
  automaticSuccessor,
  ambiguousEvents,
  repeatedStale,
  sameTarget,
  totalOnly,
  markedWarmup,
  nativeWarmups,
  refusedFrame,
  unmatchedEndings,
  rejectedBeforeWarmup,
  silentInterrupt,
  subscriptionLimit,
  twoInterrupts,
  unsupportedControl,
} from "../socket-sequences.ts";
import { checkCanaries, marker } from "./privacy.ts";
import { origin } from "./provider.ts";
import { launch, scratch } from "./scratch.ts";
import { socketRecords } from "./socket-records.ts";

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
    response: marker(),
  };
  const box = marker();
  const expected = socketRecords(canaries.response);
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
  const signal = AbortSignal.timeout(30_000);
  const open = (key: string) =>
    new WebSocket(`ws://127.0.0.1:${door}/v1/responses`, {
      headers: {
        authorization: `Bearer ${key}`,
        "session-id": canaries.session,
        "x-signalbox-priority": "low",
        "x-signalbox-box": box,
      },
    });
  const connectPeer = async () => {
    const connected = once(upstream, "connection", { signal });
    const client = open(canaries.key);
    scope.defer(() => {
      client.terminate();
    });
    await once(client, "open", { signal });
    const connection: unknown[] = await connected;
    const [peer] = connection;
    assert.ok(peer instanceof WebSocket);
    return { client, upstream: peer };
  };
  const { client, upstream: peer } = await connectPeer();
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
  await answer(canaries.response, 30, 4, canaries.reply);
  await relay(client, peer, interrupt(canaries.response));
  await relay(client, peer, createMessage(canaries.prompt, canaries.response));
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
  // Replay the same two response IDs across a reconnect to check deduplication.
  const replay = async (sequence: typeof silentInterrupt) => {
    const pair = await connectPeer();
    await sequence(pair);
    const closed = once(pair.upstream, "close", { signal });
    pair.client.close();
    await closed;
  };
  await replay(silentInterrupt);
  await replay(twoInterrupts);
  await replay(repeatedStale);
  await replay(sameTarget);
  const dropped = await connectPeer();
  await sameTarget(dropped);
  const disconnected = once(dropped.client, "close", { signal });
  dropped.upstream.close();
  await disconnected;
  await replay(totalOnly);
  await replay(ambiguousEvents);
  await replay(refusedFrame);
  await replay(nativeWarmups);
  await replay(markedWarmup);
  await replay(unmatchedEndings);
  await replay(rejectedBeforeWarmup);
  await replay(unsupportedControl);
  await replay(async (pair) => {
    await automaticSuccessor(pair, true);
  });
  await subscriptionLimit(await connectPeer());
  await assert.rejects(
    once(open(canaries.refused), "open", { signal }),
    /Unexpected server response: 429/u
  );
  // Leave two active responses for the shutdown deadline, one with a
  // provider total and one without any token counts.
  const stopping = await connectPeer();
  await relay(stopping.upstream, stopping.client, created("unknown-stop"));
  await relay(
    stopping.upstream,
    stopping.client,
    '{"type":"response.in_progress","response":{"id":"measured-stop","usage":{"total_tokens":17}}}'
  );
  const records = await poll(
    () => {
      const lines = engine.read("logs");
      return lines.filter((line) =>
        line.includes('"iii.function":"gateway::turn"')
      ).length ===
        expected.turnCount - 1
        ? lines
        : undefined;
    },
    250,
    Date.now() + 10_000
  );
  assert.ok(records, "Expected every turn record before stopping");
  assert.deepEqual(await gateway.stop(), {
    code: 0,
    sentTerm: true,
    signal: null,
    forced: false,
  });

  const spans = await poll(
    () => {
      const lines = engine.read("spans");
      return lines.filter((line) =>
        line.includes('"name":"call gateway::turn"')
      ).length === expected.turnCount
        ? lines
        : undefined;
    },
    250,
    Date.now() + 10_000
  );
  assert.ok(spans, "Expected one span per turn");
  checkCanaries("engine spans", spans.join("\n"), { ...canaries, box });
  const logs = engine.read("logs");
  checkCanaries("engine logs", logs.join("\n"), canaries);
  checkCanaries("worker", gateway.output(), canaries);
  expected.verify(logs, box);
  process.stdout.write(
    `WebSocket acceptance passed. ${expected.turnCount} turn records, five preparations, eleven uncounted responses and nine separate socket errors. No private data in spans.\n`
  );
};

await run();
