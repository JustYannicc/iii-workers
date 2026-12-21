import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Predicate } from "effect";
import { test } from "vitest";

import { boundAccessClient } from "../src/client.ts";
import { secret } from "../src/keys.ts";
import { respondReady } from "../src/testing.ts";

test("a managed exchange rechecks ownership after the socket challenge", async (t) => {
  const token = { pool: "example", owner: secret(), generation: 1 };
  let confirmed = true;
  let suspend = true;
  const paths: string[] = [];
  const server = createServer((req, res) => {
    req.resume();
    if (req.url === "/internal/ready") {
      confirmed = !suspend;
      respondReady(req, res, token);
      return;
    }
    paths.push(req.url ?? "");
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  t.onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && !Predicate.isString(address));
  const access = boundAccessClient(address.port, token, () => confirmed);
  const exchange = async () =>
    await access.exchange(
      "/access/v1/logout",
      Buffer.from("{}"),
      secret(),
      new AbortController().signal
    );
  await assert.rejects(exchange(), {
    name: "AccessExchangeError",
    reason: "unavailable",
  });
  assert.deepEqual(paths, []);
  suspend = false;
  const response = await exchange();
  assert.equal(response.status, 200);
  assert.deepEqual(paths, ["/access/v1/logout"]);
});
