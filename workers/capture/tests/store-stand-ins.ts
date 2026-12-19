// Stand-ins for what the store touches: iii's state worker with a private namespace (the
// accessors answer `function_not_found` until the claim, as on the engine) and iii's storage
// worker, whose signed addresses point at a server on loopback that keeps objects in memory.
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Layer, Schema } from "effect";
import { CallFailed, implement, serve, testLayer } from "iii-effect";

import { deleteObject, presignUrl } from "../src/store-objects.ts";
import type { CaptureRecord } from "../src/store-record.ts";
import {
  claimNamespace,
  privateGet,
  privateList,
  privateSwap,
} from "../src/store-state.ts";

export interface Sent {
  readonly functionId: string;
  readonly payload: unknown;
}

const OBJECT_PATH = /^\/o\//u;

/** Objects by key, answered on loopback: GET and PUT under /o/<key>. */
export const storageServer = async () => {
  const objects = new Map<string, Buffer>();
  const failing = { puts: false };
  const server = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const key = decodeURIComponent(path).replace(OBJECT_PATH, "");
    if (request.method === "PUT") {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      request.on("end", () => {
        if (failing.puts) {
          response.writeHead(500).end();
          return;
        }
        objects.set(key, Buffer.concat(chunks));
        response.writeHead(200).end();
      });
      return;
    }
    const found = objects.get(key);
    if (found === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-length": String(found.length) });
    response.end(found);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return {
    base: `http://127.0.0.1:${port}/o/`,
    close: async () => {
      server.close();
      await once(server, "close");
    },
    failing,
    objects,
  };
};

const PRIVATE = "capture::state::";

const notFound = (functionId: string) =>
  Effect.fail(
    new CallFailed({
      code: "function_not_found",
      functionId,
      message: `${functionId} is not registered`,
    })
  );

/** A test worker named `capture` whose state and storage calls these stand-ins answer. */
export const storeWorld = (base: string, objects: Map<string, Buffer>) => {
  const claims = new Set<string>();
  const records = new Map<string, CaptureRecord>();
  const sent: Sent[] = [];
  const standIns = serve(
    implement(claimNamespace, ({ scopes }) =>
      Effect.sync(() => {
        const fresh = scopes.filter((scope) => !claims.has(scope));
        for (const scope of fresh) {
          claims.add(scope);
        }
        return { claimed: fresh.length > 0 };
      })
    ),
    implement(privateGet, ({ key }) =>
      Effect.sync(() => records.get(key) ?? null)
    ),
    implement(privateList, () => Effect.sync(() => [...records.values()])),
    // Without `expected`, as the store sends it: written only when the key is absent.
    implement(privateSwap, ({ key, value }) =>
      Effect.sync(() => {
        const current = records.get(key);
        if (current !== undefined) {
          return { current, swapped: false };
        }
        records.set(key, value);
        return { durable: true, swapped: true };
      })
    ),
    implement(presignUrl, ({ key }) =>
      Effect.succeed({
        expires_at: "2099-01-01T00:00:00Z",
        url: `${base}${encodeURIComponent(key)}?sig=x`,
      })
    ),
    implement(deleteObject, ({ key }) =>
      Effect.sync(() => ({ deleted: objects.delete(key) }))
    )
  );
  const layer = standIns.pipe(
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId, payload }, proceed) => {
          sent.push({ functionId, payload });
          return functionId.startsWith(PRIVATE) && claims.size === 0
            ? notFound(functionId)
            : proceed;
        },
        name: "capture",
      })
    )
  );
  return { claims, layer, records, sent };
};
