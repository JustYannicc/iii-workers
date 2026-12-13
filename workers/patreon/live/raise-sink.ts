// A sink for the live proof's give-up step, on a scratch engine only: a loopback proxy between the
// patreon worker and the engine (III_URL) that passes everything on both ways, except, while it
// swallows, the engine's invocation of patreon::on-membership on the worker. The worker's own raise
// then never gets an answer and fails with the SDK's TIMEOUT: a raise that may have landed. It
// prints `PROXY <url>` for the worker to connect to and `swallowed <n>` for each invocation it
// dropped; `swallow on` and `swallow off` on stdin switch it. It runs beside the stand-in, which
// registers as `connect`: never where the real connect runs.
//
// Two workers registering the event (one that never answers, first) was the first lever tried:
// the engine sends a remote call to the first registrant, but also tells only that one about the
// observers, so the patreon worker, registered second, sees none and its looks skip.
import { createInterface } from "node:readline";

import { Schema } from "effect";
import { WebSocket, WebSocketServer } from "ws";
import type { RawData } from "ws";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const EVENT = "patreon::on-membership";
const Listening = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));
let swallowing = false;
let swallowed = 0;

createInterface({ input: process.stdin }).on("line", (line) => {
  swallowing = line.trim() === "swallow on";
  console.log(`swallow ${swallowing ? "on" : "off"}`);
});

/** Whether a message from the engine is the invocation of the event on the worker. */
const isTheEvent = (data: RawData, binary: boolean) => {
  if (binary) {
    return false;
  }
  const text = Array.isArray(data)
    ? Buffer.concat(data).toString("utf-8")
    : new TextDecoder().decode(data);
  return text.includes('"invokefunction"') && text.includes(`"${EVENT}"`);
};

const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
server.on("connection", (worker, request) => {
  const engine = new WebSocket(`${url}${request.url ?? ""}`);
  const held: [RawData, boolean][] = [];
  engine.on("open", () => {
    for (const [data, binary] of held.splice(0)) {
      engine.send(data, { binary });
    }
  });
  worker.on("message", (data, binary) => {
    if (engine.readyState === WebSocket.OPEN) {
      engine.send(data, { binary });
    } else {
      held.push([data, binary]);
    }
  });
  engine.on("message", (data, binary) => {
    if (swallowing && isTheEvent(data, binary)) {
      swallowed += 1;
      console.log(`swallowed ${swallowed}`);
      return;
    }
    worker.send(data, { binary });
  });
  const closeBoth = () => {
    worker.close();
    engine.close();
  };
  worker.on("close", closeBoth);
  engine.on("close", closeBoth);
  worker.on("error", closeBoth);
  engine.on("error", closeBoth);
});
server.on("listening", () => {
  const { port } = Listening(server.address());
  console.log(`PROXY ws://127.0.0.1:${port}`);
});
