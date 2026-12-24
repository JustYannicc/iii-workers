// A small HTTP server for a test, on a free port or a Unix socket, gone when the test ends.
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Option, Schema } from "effect";
import { onTestFinished } from "vitest";

const readAddress = Schema.decodeUnknownOption(
  Schema.Struct({ port: Schema.Int })
);

/** Answers each request, whose body it is handed. Answers its origin, empty for a socket. */
export const listen = async (
  answer: (
    request: IncomingMessage,
    response: ServerResponse,
    text: string
  ) => void,
  socket?: string
) => {
  const server = createServer((request, response) => {
    const answering = async () => {
      let text = "";
      for await (const chunk of request.setEncoding("utf-8")) {
        text += String(chunk);
      }
      answer(request, response, text);
    };
    answering().catch(() => {
      response.destroy();
    });
  });
  if (socket === undefined) {
    server.listen(0, "127.0.0.1");
  } else {
    server.listen(socket);
  }
  await once(server, "listening");
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return Option.match(readAddress(server.address()), {
    onNone: () => "",
    onSome: ({ port }) => `http://127.0.0.1:${port}`,
  });
};
