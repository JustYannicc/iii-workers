// What a request that was never answered says about what it asked for: nothing listening means
// nothing was done, no answer within the time means it may have been.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";

import { Effect, Redacted } from "effect";
import { onTestFinished, test } from "vitest";

import { actJson, askJson } from "../src/http.ts";

const where = (base: string) => ({
  base,
  token: Redacted.make("never-shown"),
  what: "the homeserver",
});
/** Starts a server on a free loopback port; its address. */
const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address instanceof Object);
  return `http://127.0.0.1:${address.port}`;
};
const request = { json: {}, method: "PUT", path: "/send", seconds: 1 } as const;

test("with nothing listening nothing was done; without an answer in time it may have been", async () => {
  const silent = createServer(() => {
    // Takes the request and never answers it.
  });
  const listening = where(await listen(silent));
  onTestFinished(() => {
    silent.closeAllConnections();
    silent.close();
  });
  const gone = createServer();
  const nobody = where(await listen(gone));
  gone.close();
  await once(gone, "close");

  const unasked = await Effect.runPromise(
    Effect.flip(actJson(nobody, request))
  );
  assert.equal(unasked._tag, "BackendUnavailable");
  const unanswered = await Effect.runPromise(
    Effect.flip(actJson(listening, request))
  );
  assert.equal(unanswered._tag, "OutcomeUnknown");
  assert.match(unanswered.reason, /no answer within 1 seconds$/u);
  // A read of the same silence is only unavailable.
  const read = await Effect.runPromise(
    Effect.flip(
      askJson(listening, { method: "GET", path: "/read", seconds: 1 })
    )
  );
  assert.equal(read._tag, "BackendUnavailable");
});
