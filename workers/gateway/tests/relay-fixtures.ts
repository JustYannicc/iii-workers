import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, IncomingMessage } from "node:http";
import type { ClientRequest, Server, ServerResponse } from "node:http";

import { Effect, Schema } from "effect";
import { waitFor } from "iii-effect";

import { relayHttp, relayUpgrade } from "../src/relay.ts";
import { responseHistory } from "../src/response-history.ts";
import type { SocketErrorFacts, TurnFacts } from "../src/turn-contract.ts";
import { framingOf } from "../src/upstream-request.ts";

export const until = async (what: string, done: () => boolean) => {
  await Effect.runPromise(waitFor(what, done));
};

/** The answer to `req`, once it starts. */
export const responseOf = async (req: ClientRequest) => {
  const answers: unknown[] = await once(req, "response");
  const [res] = answers;
  assert.ok(res instanceof IncomingMessage);
  return res;
};

export const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && !Schema.is(Schema.String)(address));
  return address.port;
};

/** A fake proxy and a front door in front of it; `answer` plays the proxy. */
export const setUp = async (
  answer: (req: IncomingMessage, res: ServerResponse, body: string) => void,
  totalMs = 60_000
) => {
  const facts: TurnFacts[] = [];
  const preparations: TurnFacts[] = [];
  const errors: SocketErrorFacts[] = [];
  const seen: { headers: string[]; body: string; closed: boolean }[] = [];
  const proxy = createServer((req, res) => {
    const entry = { body: "", closed: false, headers: req.rawHeaders };
    seen.push(entry);
    req.on("data", (chunk: Buffer) => {
      entry.body += chunk.toString();
    });
    res.on("close", () => {
      entry.closed = true;
    });
    req.on("end", () => {
      answer(req, res, entry.body);
    });
  });
  const proxyPort = await listen(proxy);
  const target = {
    connectMs: 2000,
    idleMs: 10_000,
    instance: "main",
    totalMs,
    url: new URL(`http://127.0.0.1:${proxyPort}`),
  };
  const door = createServer((req, res) => {
    relayHttp(req, res, target, framingOf(req), (f) => {
      facts.push(f);
    });
  });
  const history = responseHistory();
  door.on("upgrade", (req, socket, head) => {
    relayUpgrade(
      req,
      socket,
      head,
      target,
      (f) => {
        facts.push(f);
      },
      (f) => {
        preparations.push(f);
      },
      (f) => {
        errors.push(f);
      },
      history
    );
  });
  const doorPort = await listen(door);
  const close = () => {
    proxy.closeAllConnections();
    door.closeAllConnections();
    proxy.close();
    door.close();
  };
  return { close, doorPort, facts, preparations, errors, proxy, seen };
};

export const SSE = [
  'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-haiku-5-5","usage":{"input_tokens":12,"cache_read_input_tokens":3,"output_tokens":1}}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hello"}}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":7}}\n\n',
];
