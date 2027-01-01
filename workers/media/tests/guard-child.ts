// The parent holds the listening socket but waits synchronously so only the guard accepts.
// Run the client here too, then exit without closing the listener, as on an abrupt stop.
import assert from "node:assert/strict";
import { once } from "node:events";
import { get, IncomingMessage } from "node:http";

process.env.LISTEN_PID = String(process.pid);
await import("../container/guard/serve.ts");
const socketPath = process.env.TEST_SOCKET;
assert.ok(socketPath !== undefined && socketPath !== "");
const asking = get({
  agent: false,
  path: "http://127.0.0.1:9/",
  socketPath,
});
const answers: unknown[] = await once(asking, "response");
const [response] = answers;
assert.ok(response instanceof IncomingMessage);
assert.equal(response.statusCode, 403);
assert.equal(response.statusMessage, "Blocked Address");
process.exit(0);
