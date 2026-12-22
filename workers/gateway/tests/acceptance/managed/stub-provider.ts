// A stand-in for CLIProxyAPI on the pool's private proxy socket. Synthetic only:
// it reaches only the scratch vault socket for the renewal readback.
//   node stub-provider.ts <socket> <state-dir>
// <state-dir>/slots.json   the accounts it serves: [{ account, provider }]
// <state-dir>/key          the proxy key (64 hex) the pool presents
// <state-dir>/faults.json  rules read on every transmission:
//   [{ id, marker?, account?, fault, once? }]
//   fault: reject429 | before_first_byte | after_first_byte | hang | slow
// <state-dir>/transmissions.jsonl  one line per upstream transmission. It never
// records prompt text: only the request's proof marker, which carries no canary.
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { text as readBody } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";

import { Schema } from "effect";

import { verifyClaim, issue, healthySnapshot } from "./renewal-provider.ts";

const [socket, state] = process.argv.slice(2);
if (socket === undefined || state === undefined) {
  throw new Error("usage: stub-provider.ts <socket> <state-dir>");
}
const key = readFileSync(path.join(state, "key"), "utf-8").trim();
const slots = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        account: Schema.String,
        provider: Schema.String,
      })
    )
  )
)(readFileSync(path.join(state, "slots.json"), "utf-8"));
const log = path.join(state, "transmissions.jsonl");
const consumed = new Set<string>();
let seq = 0;
// One provider reading for the whole run: a newer reading would fold earlier local
// charges into the provider's balance, and the drill counts those charges.
const initialReading = Date.now() - 1000;
// Long enough that the first byte reaches the caller before the connection drops.
const AFTER_FIRST_BYTE_MS = 400;

const parseRules = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        marker: Schema.optionalKey(Schema.String),
        account: Schema.optionalKey(Schema.String),
        fault: Schema.Literals([
          "reject429",
          "before_first_byte",
          "after_first_byte",
          "hang",
          "slow",
        ]),
        once: Schema.optionalKey(Schema.Boolean),
        chunks: Schema.optionalKey(Schema.Int),
        delayMs: Schema.optionalKey(Schema.Int),
      })
    )
  )
);
const rules = () =>
  parseRules(readFileSync(path.join(state, "faults.json"), "utf-8"));
const parseBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.JsonObject)
);
const record = (entry: Readonly<Record<string, Schema.Json>>) => {
  appendFileSync(log, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
};

const route = (
  account: string,
  provider: string,
  observedAt = initialReading
) => ({
  account,
  aliases: [],
  billing: "quota",
  connected: true,
  healthy: true,
  maxStreams: 4,
  model:
    provider === "codex" && account === "a1" ? "held-model" : "proof-model",
  observedAt,
  provider,
  restriction: null,
  windows: [
    {
      bucket: `${account}-requests`,
      cadence: "fixed",
      unit: "requests",
      kind: "quota",
      limit: 1000,
      observedAt,
      periodMs: 3_600_000,
      remaining: 1000,
      resetAt: observedAt + 3_000_000,
      shared: false,
    },
  ],
});

const json = (res: ServerResponse, status: number, body: Schema.Json) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const markerOf = (body: string) =>
  /proof-marker:(?<m>[a-z0-9-]{4,64})/u.exec(body)?.groups?.m ?? null;

const chunk = (content: string) =>
  `data: ${JSON.stringify({
    id: "chatcmpl-proof",
    object: "chat.completion.chunk",
    created: 1,
    model: "proof-model",
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  })}\n\n`;
const usageChunk = `data: ${JSON.stringify({
  id: "chatcmpl-proof",
  object: "chat.completion.chunk",
  created: 1,
  model: "proof-model",
  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
  usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
})}\n\n`;

const attempt = (req: IncomingMessage, body: string, n: number) => {
  const account = String(req.headers["x-pool-account"] ?? "");
  const model = String(req.headers["x-pool-model"] ?? "");
  const provider = String(req.headers["x-pool-provider"] ?? "");
  const marker = markerOf(body);
  let stream = false;
  try {
    stream = parseBody(body).stream === true;
  } catch {
    /* A malformed body is answered like any other. */
  }
  const rule = rules().find(
    (r) =>
      !consumed.has(r.id) &&
      (r.marker === undefined || r.marker === marker) &&
      (r.account === undefined || r.account === account)
  );
  if (rule?.once === true) {
    consumed.add(rule.id);
  }
  const fault = rule?.fault ?? "none";
  const base = {
    seq: n,
    path: req.url ?? "",
    account,
    model,
    provider,
    marker,
    stream,
    fault,
  };
  return { base, rule, fault, stream };
};

const dispatch = async (
  req: IncomingMessage,
  res: ServerResponse,
  body: string
) => {
  seq += 1;
  const n = seq;
  const { base, rule, fault, stream } = attempt(req, body, n);
  let bytes = 0;
  let closedEarly = false;
  res.once("close", () => {
    if (!res.writableFinished) {
      closedEarly = true;
    }
  });
  const write = (text: string) => {
    bytes += Buffer.byteLength(text);
    res.write(text);
  };
  if (fault === "reject429") {
    record({ ...base, outcome: "rejected_429", bytes: 0 });
    res.writeHead(429, {
      "content-type": "application/json",
      "retry-after": "30",
    });
    res.end(
      JSON.stringify({ error: { message: "rate limited", type: "rate_limit" } })
    );
    return;
  }
  if (fault === "before_first_byte") {
    record({ ...base, outcome: "failed_before_first_byte", bytes: 0 });
    req.socket.destroy();
    return;
  }
  if (fault === "hang") {
    record({ ...base, outcome: "hang_started", bytes: 0 });
    await once(res, "close");
    record({ seq: n, outcome: "hang_closed_by_peer", bytes: 0 });
    return;
  }
  if (!stream) {
    if (fault === "after_first_byte") {
      res.writeHead(200, { "content-type": "application/json" });
      write('{"id":"chatcmpl-proof","object":"chat.com');
      record({ ...base, outcome: "failed_after_first_byte", bytes });
      await delay(AFTER_FIRST_BYTE_MS);
      req.socket.destroy();
      return;
    }
    const answer = JSON.stringify({
      id: "chatcmpl-proof",
      object: "chat.completion",
      created: 1,
      model: "proof-model",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "ok" },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    });
    res.writeHead(200, { "content-type": "application/json" });
    bytes = Buffer.byteLength(answer);
    res.end(answer);
    record({ ...base, outcome: "completed", bytes });
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  write(chunk("o"));
  record({ ...base, outcome: "first_byte", bytes });
  if (fault === "after_first_byte") {
    await delay(AFTER_FIRST_BYTE_MS);
    req.socket.destroy();
    record({ seq: n, outcome: "failed_after_first_byte", bytes });
    return;
  }
  const chunks = fault === "slow" ? (rule?.chunks ?? 40) : 1;
  const delayMs = fault === "slow" ? (rule?.delayMs ?? 250) : 0;
  const sendChunk = async (i: number): Promise<boolean> => {
    if (i >= chunks) {
      return true;
    }
    if (delayMs > 0) {
      await delay(delayMs);
    }
    if (closedEarly || res.destroyed) {
      record({ seq: n, outcome: "closed_by_peer", bytes, chunksSent: i + 1 });
      return false;
    }
    write(chunk("k"));
    if (fault === "slow") {
      // One line per chunk so a later reader can see what left after a lease moved.
      record({ seq: n, outcome: "chunk", bytes, chunk: i + 1 });
    }
    return await sendChunk(i + 1);
  };
  if (!(await sendChunk(0))) {
    return;
  }
  write(usageChunk);
  bytes += Buffer.byteLength("data: [DONE]\n\n");
  res.end("data: [DONE]\n\n");
  record({ seq: n, outcome: "completed", bytes });
};

const server = createServer((req, res) => {
  const handle = async () => {
    const body = await readBody(req);
    if (
      req.headers.authorization !== `Bearer ${key}` ||
      req.method !== "POST"
    ) {
      record({ path: req.url ?? "", outcome: "refused_auth" });
      res.writeHead(401);
      res.end();
      return;
    }
    if (
      req.url === "/vault-ready" &&
      !(await verifyClaim(state, key, req.headers["x-pool-probe"]))
    ) {
      json(res, 503, { error: "readback_failed" });
      return;
    }
    switch (req.url ?? "") {
      case "/fixture/exchange": {
        res.end(issue(state, body));
        return;
      }
      case "/snapshot": {
        json(
          res,
          200,
          healthySnapshot(slots.map((s) => route(s.account, s.provider)))
        );
        return;
      }
      case "/inventory": {
        // Grant drills can span a full observation cycle. Keep other drills'
        // fixed reading so their charge assertions retain the same baseline.
        const at =
          process.env.FRESH_INVENTORY === "1"
            ? Date.now() - 1000
            : initialReading;
        json(
          res,
          200,
          slots.map((s) => route(s.account, s.provider, at))
        );
        return;
      }
      case "/accounting": {
        // Only service (metered) slots are accounted; this pool has none.
        json(res, 200, []);
        return;
      }
      case "/slots":
      case "/vault-ready": {
        json(
          res,
          200,
          slots.map((s) => ({
            account: s.account,
            provider: s.provider,
            service: false,
            inactive: false,
          }))
        );
        return;
      }
      case "/capabilities": {
        json(
          res,
          200,
          slots.map((s) => ({
            account: s.account,
            provider: s.provider,
            method: "loopback",
            status: "connected",
          }))
        );
        return;
      }
      case "/v1/chat/completions":
      case "/v1/responses":
      case "/v1/messages": {
        await dispatch(req, res, body);
        return;
      }
      default: {
        json(res, 404, { error: "not_found" });
      }
    }
  };
  handle().catch(() => {
    res.destroy();
  });
});

server.listen(socket, () => {
  chmodSync(socket, 0o600);
  writeFileSync(path.join(state, "ready"), String(process.pid));
});
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
