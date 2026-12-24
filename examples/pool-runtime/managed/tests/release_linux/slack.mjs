// A stand-in for Slack on loopback, inside the disposable engine container. Nothing leaves it.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";

const state = "/run/pool/state";
// Only its digest, so that a search of the running engine finds no copy of the token here.
const accepted =
  "f7e9675c583ea0341d7f86dc81696c18f3e4f80c382bf58bb0367550c1d588b9";
let count = 0;

const reply = (response, body) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

export function serveSlack(port) {
  createServer((request, response) => {
    if (existsSync(`${state}/slack-away`)) {
      request.socket.destroy();
      return;
    }
    let raw = "";
    request.on("data", (part) => {
      raw += part;
    });
    request.on("end", () => {
      const allowed =
        createHash("sha256")
          .update(request.headers.authorization ?? "")
          .digest("hex") === accepted;
      const post = request.url === "/api/chat.postMessage";
      // The counter keeps two messages of one millisecond apart.
      count += 1;
      const now = Date.now();
      const ts = `${Math.floor(now / 1000)}.${String((now % 1000) * 1000 + (count % 1000)).padStart(6, "0")}`;
      appendFileSync(
        `${state}/slack.jsonl`,
        `${JSON.stringify({ allowed, body: post ? JSON.parse(raw) : null, path: request.url, ts })}\n`,
        { mode: 0o600 }
      );
      if (allowed) {
        reply(response, {
          ok: true,
          ...(post && { channel: JSON.parse(raw).channel, ts }),
        });
      } else {
        reply(response, { error: "invalid_auth", ok: false });
      }
    });
  }).listen(port, "127.0.0.1");
}
