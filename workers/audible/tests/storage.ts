// Stand-ins for what a copy touches besides Audible's API: iii's storage worker (in memory, with
// signed PUTs answered by a server on loopback), Audible's download server, and connect's device
// facts. They are served on the test worker like any function.
import { once } from "node:events";
import { createServer } from "node:http";

import { accountDevice, NotOwner } from "connect/contracts";
import { Effect, Layer } from "effect";
import { implement, serve } from "iii-effect";
import {
  getObject,
  headObject,
  presignUrl,
  putObject,
} from "iii-effect-adapters/storage";

import { webFetch } from "../src/download.ts";

/** Objects by `bucket/key`. */
export type Objects = Map<string, Buffer>;

/**
 * A server on loopback: `files` by path for GET, and PUTs into `objects` under /put/<bucket>/<key>.
 * `onPut` runs as each PUT arrives, before it is answered, while the file being sent still exists.
 */
export const loopback = async (
  files: Record<string, Buffer>,
  objects: Objects,
  onPut?: () => Promise<void>
) => {
  const server = createServer((request, response) => {
    const path = decodeURIComponent((request.url ?? "/").split("?")[0] ?? "/");
    if (request.method === "PUT" && path.startsWith("/put/")) {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      request.on("end", () => {
        objects.set(path.slice("/put/".length), Buffer.concat(chunks));
        const looked = onPut === undefined ? Promise.resolve() : onPut();
        void looked
          .then(() => response.writeHead(200).end())
          .catch(() => response.writeHead(500).end());
      });
      return;
    }
    const file = files[path];
    if (request.method === "GET" && file) {
      response.writeHead(200, {
        "content-length": String(file.length),
        "content-type": "audio/vnd.audible.aaxc",
      });
      response.end(file);
      return;
    }
    response.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the loopback server has no port");
  }
  const { port } = address;
  return {
    close: async () => {
      server.close();
      await once(server, "close");
    },
    url: `http://127.0.0.1:${port}`,
  };
};

/** As iii's storage worker fails for an object it has not. */
const missing = (key: string) =>
  Effect.die(
    new Error(
      `handler error: ${JSON.stringify({ code: "OBJECT_NOT_FOUND", key })}`
    )
  );

/**
 * iii's storage worker in memory, and connect's device facts for the account: none when connect
 * does not answer, or `not_owner` when it refuses this worker as connect refuses another's.
 */
export const storageAndDevice = (
  base: string,
  objects: Objects,
  device: typeof accountDevice.output.Type | null | "not_owner"
) =>
  Layer.mergeAll(
    serve(
      implement(presignUrl, ({ bucket, key }) =>
        Effect.succeed({
          expires_at: "2099-01-01T00:00:00Z",
          url: `${base}/put/${bucket}/${key}`,
        })
      ),
      implement(putObject, ({ body_base64: body, bucket, key }) =>
        Effect.sync(() => {
          const bytes = Buffer.from(body, "base64");
          objects.set(`${bucket}/${key}`, bytes);
          return { etag: "e1", size: bytes.length };
        })
      ),
      implement(headObject, ({ bucket, key }) => {
        const found = objects.get(`${bucket}/${key}`);
        return found === undefined
          ? missing(key)
          : Effect.succeed({
              content_type: "audio/mp4",
              etag: "e1",
              last_modified: "2026-12-01T00:00:00Z",
              size: found.length,
            });
      }),
      // iii's web worker, fetching for real from the loopback server.
      implement(webFetch, ({ url }) =>
        Effect.promise(async () => {
          const answer = await fetch(url);
          return {
            body: Buffer.from(await answer.arrayBuffer()).toString("base64"),
            ok: true,
            status: answer.status,
          };
        })
      ),
      // A missing object fails the call, as the storage worker's OBJECT_NOT_FOUND does.
      implement(getObject, ({ bucket, key }) => {
        const found = objects.get(`${bucket}/${key}`);
        return found
          ? Effect.succeed({
              body_base64: found.toString("base64"),
              content_type: "application/json",
              etag: "e1",
              length: found.length,
              offset: 0,
              size: found.length,
            })
          : missing(key);
      })
    ),
    device === null
      ? Layer.empty
      : serve(
          implement(accountDevice, ({ service }) =>
            device === "not_owner"
              ? Effect.fail(new NotOwner({ service }))
              : Effect.succeed(device)
          )
        )
  );
