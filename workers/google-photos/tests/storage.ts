import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Schema } from "effect";
import { implement, serve } from "iii-effect";
import { deleteObject, presignUrl } from "iii-effect-adapters/storage";
import { onTestFinished } from "vitest";

/** A server on loopback taking signed uploads; what each upload carried is recorded. */
export const storageAt = async (status = 200) => {
  const uploads: {
    readonly body: Buffer;
    readonly method: string;
    readonly path: string;
    readonly type: string;
  }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      uploads.push({
        body: Buffer.concat(chunks),
        method: request.method ?? "",
        path: request.url ?? "",
        type: request.headers["content-type"] ?? "",
      });
      if (status === 307 && request.url !== "/elsewhere") {
        response.setHeader("location", "/elsewhere");
      }
      response.statusCode = status;
      response.end();
    });
  });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => {
    server.close();
  });
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  const deleted: string[] = [];
  const signed: (typeof presignUrl.input.Type)[] = [];
  const layer = serve(
    implement(presignUrl, (input) =>
      Effect.sync(() => {
        signed.push(input);
        return {
          expires_at: "2099-01-01T00:00:00Z",
          url: `http://127.0.0.1:${port}/${input.bucket}/${encodeURIComponent(input.key)}`,
        };
      })
    ),
    implement(deleteObject, (input) =>
      Effect.sync(() => {
        deleted.push(input.key);
        return { deleted: true };
      })
    )
  );
  return { deleted, layer, signed, uploads };
};
