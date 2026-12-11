// A local HTTP server for tests that need a real one: each request is answered by `answer`, and
// every request's path, method, content type and body are kept.
import { once } from "node:events";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";

import { Schema } from "effect";

export interface Received {
  readonly path: string;
  readonly method: string;
  readonly contentType: string;
  readonly body: Buffer;
}

export const serverOf = async (answer: (response: ServerResponse) => void) => {
  const asked: string[] = [];
  const received: Received[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      asked.push(request.url ?? "");
      received.push({
        body: Buffer.concat(chunks),
        contentType: request.headers["content-type"] ?? "",
        method: request.method ?? "",
        path: request.url ?? "",
      });
      answer(response);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return {
    asked,
    base: `http://127.0.0.1:${port}`,
    close: async () => {
      server.close();
      await once(server, "close");
    },
    received,
  };
};
