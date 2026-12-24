import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, get } from "node:http";

import { Schema } from "effect";
import { onTestFinished, test } from "vitest";

import { publicLookup } from "../src/lookup.ts";

const Listening = Schema.Struct({ port: Schema.Int });

test("a connection to a name that answers this machine is refused as it is made", async () => {
  let asked = 0;
  const server = createServer((_request, response) => {
    asked += 1;
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.close();
  });
  const { port } = Schema.decodeUnknownSync(Listening)(server.address());
  const request = get({ host: "localhost", lookup: publicLookup, port });
  // Waiting for an answer fails with the connection's own error.
  await assert.rejects(
    once(request, "response"),
    /localhost answers no public address/u
  );
  assert.equal(asked, 0);
});
