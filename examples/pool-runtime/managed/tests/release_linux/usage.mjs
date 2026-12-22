// Local counterpart of the Go proxy's SOCKS test listener. Accept only the
// usage request and opt-in synthetic turns. No DNS lookup or outbound connection.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer as httpsServer } from "node:https";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const state = "/run/pool/state";
const host = "chatgpt.com";
const connect = Buffer.concat([
  Buffer.from([5, 1, 0, 3, host.length]),
  Buffer.from(host),
  Buffer.from([1, 187]),
]);

export function serveUsage(port) {
  const start = Math.floor(Date.now() / 1000);
  const usage = httpsServer(
    {
      cert: readFileSync(`${state}/usage.crt`),
      key: readFileSync(`${state}/usage.key`),
    },
    (request, response) => {
      const slot = request.headers["chatgpt-account-id"];
      if (
        request.method === "POST" &&
        request.url === "/backend-api/codex/responses" &&
        request.headers.host === host &&
        (slot === "a1" || slot === "a2") &&
        existsSync(`${state}/serve-turns`)
      ) {
        request.on("end", async () => {
          appendFileSync(`${state}/turns`, "1");
          // Hold a synthetic reply long enough to observe the committed reservation.
          const deadline = Date.now() + 7000;
          while (existsSync(`${state}/hold-reply`)) {
            if (Date.now() >= deadline) {
              response.writeHead(504).end();
              return;
            }
            await delay(30);
          }
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.end(
            'data: {"type":"response.completed","response":{"id":"resp","model":"gpt-5","status":"completed","output":[],"usage":{"input_tokens":3,"output_tokens":2,"total_tokens":5}}}\n\n'
          );
        });
        request.resume();
        return;
      }
      if (
        request.method !== "GET" ||
        request.url !== "/backend-api/wham/usage" ||
        request.headers.host !== host ||
        (slot !== "a1" && slot !== "a2")
      ) {
        response.writeHead(404).end();
        return;
      }
      const complete = slot === "a1" || existsSync(`${state}/publish-both`);
      const window = (seconds) => ({
        used_percent: 10,
        limit_window_seconds: seconds,
        reset_at: start + seconds,
      });
      if (!complete) {
        response.once("finish", () => {
          writeFileSync(`${state}/partial-sent`, "sent");
        });
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          rate_limit: {
            primary_window: window(18000),
            ...(complete && { secondary_window: window(604800) }),
          },
        })
      );
    }
  );
  createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.setTimeout(10000, () => socket.destroy());
    let expected = Buffer.from([5, 1, 0]);
    function accept() {
      const bytes = socket.read(expected.length);
      if (!bytes) return;
      if (!bytes.equals(expected)) {
        socket.destroy();
        return;
      }
      if (expected !== connect) {
        expected = connect;
        socket.write(Buffer.from([5, 0]));
        return;
      }
      socket.off("readable", accept);
      socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
      usage.emit("connection", socket);
    }
    socket.on("readable", accept);
  }).listen(port, "127.0.0.1");
}
