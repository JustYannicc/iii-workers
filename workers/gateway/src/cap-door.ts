import { createHash } from "node:crypto";
import { STATUS_CODES } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { Effect } from "effect";
import type { IIIWorker } from "iii-effect";

import type { KeyCap } from "./cap-settings.ts";
import { makeCaps } from "./cap-state.ts";
import { refuseSocket } from "./model-routes.ts";
import type { CurrentSettings } from "./settings.ts";
import type { TurnFacts } from "./turn-contract.ts";

type RecordTurn = (facts: TurnFacts) => void;
type Reply = ServerResponse | Duplex;

// The proxy tries each of these locations until it finds a key it accepts. A second
// header must not hide a capped key. Match the first value of each, as the proxy does.
const matchCap = (req: IncomingMessage, caps: ReadonlyMap<string, KeyCap>) => {
  const headers = req.headersDistinct;
  const url = req.url ?? "";
  const query = new URLSearchParams(
    url.includes("?") ? url.slice(url.indexOf("?") + 1) : ""
  );
  const keys = [
    headers.authorization?.[0]?.replace(/^bearer\s+/iu, "").trim(),
    headers["x-goog-api-key"]?.[0],
    headers["x-api-key"]?.[0],
    query.get("key"),
    query.get("auth_token"),
  ];
  let found: KeyCap | undefined;
  for (const key of keys) {
    if (key === undefined || key === null || key === "") {
      continue;
    }
    const cap = caps.get(createHash("sha256").update(key).digest("hex"));
    if (cap !== undefined) {
      if (found !== undefined && found !== cap) {
        return "ambiguous";
      }
      found = cap;
    }
  }
  return found;
};

const refuse = (
  reply: Reply,
  status: number,
  code: string,
  retryAfter?: number
) => {
  const body = JSON.stringify({ error: { code } });
  if ("writeHead" in reply) {
    if (retryAfter !== undefined) {
      reply.setHeader("retry-after", String(retryAfter));
    }
    reply.writeHead(status, {
      "cache-control": "no-store",
      connection: "close",
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    });
    reply.end(body);
    return;
  }
  refuseSocket(reply, `${status} ${STATUS_CODES[status]}`, body, retryAfter);
};

export const capDoor = (record: RecordTurn) =>
  Effect.gen(function* keyCaps() {
    const run = Effect.runForkWith(
      yield* Effect.context<IIIWorker | CurrentSettings>()
    );
    const admit = yield* makeCaps;
    const caps = new Map<string, KeyCap>();
    return {
      configure: (entries: readonly KeyCap[]) => {
        caps.clear();
        for (const entry of entries) {
          caps.set(entry.sha256.toLowerCase(), entry);
        }
      },
      relay: (
        req: IncomingMessage,
        reply: Reply,
        start: (done: RecordTurn) => void
      ) => {
        const cap = caps.size === 0 ? undefined : matchCap(req, caps);
        if (cap === undefined) {
          start(record);
          return;
        }
        if (cap === "ambiguous") {
          refuse(reply, 400, "multiple_client_keys");
          return;
        }
        if (!("writeHead" in reply)) {
          reply.pause();
          reply.once("error", () => {
            reply.destroy();
          });
        }
        run(
          Effect.gen(function* check() {
            const result = yield* admit(cap);
            if (reply.destroyed) {
              if ("finish" in result) {
                yield* result.finish();
              }
              return;
            }
            if ("status" in result) {
              refuse(reply, result.status, result.code, result.retryAfter);
              return;
            }
            start((facts) => {
              run(result.finish(facts));
              record(facts);
            });
          })
        );
      },
    };
  });
