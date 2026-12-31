// A made-up Claude for three subscriptions behind the test's SOCKS listener. No DNS lookup or outbound connection.
// Its page and the headers of its answers show the same figures, those from before the request.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createServer as httpsServer } from "node:https";
import { createServer } from "node:net";

const state = "/run/pool/state";
const host = "api.anthropic.com";
const connect = Buffer.concat([
  Buffer.from([5, 1, 0, 3, host.length]),
  Buffer.from(host),
  Buffer.from([1, 187]),
]);
const begun = Math.ceil(Date.now() / 60_000) * 60;
const limits = {
  "5h": { used: 10, end: begun + 4 * 3600 },
  "7d": { used: 20, end: begun + 72 * 3600 },
};
const shown = ({ used, end }) => ({
  utilization: used,
  resets_at: new Date(end * 1000).toISOString(),
});
const name = (field) => `anthropic-ratelimit-unified-${field}`;
const headers = {
  [name("status")]: "allowed",
  [name("overage-status")]: "rejected",
  [name("overage-disabled-reason")]: "org_level_disabled",
  ...Object.fromEntries(
    Object.entries(limits).flatMap(([window, { used, end }]) => [
      [name(`${window}-status`), "allowed"],
      [name(`${window}-utilization`), String(used / 100)],
      [name(`${window}-reset`), String(end)],
    ])
  ),
};

const answer = (response, model) => {
  response.writeHead(200, { ...headers, "content-type": "text/event-stream" });
  const usage = {
    input_tokens: 3,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };
  for (const event of [
    {
      type: "message_start",
      message: {
        type: "message",
        id: "m",
        model,
        role: "assistant",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "ab" },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 2 },
    },
    { type: "message_stop" },
  ])
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
};

const json = (response, value) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
};

export function serveUsage(port) {
  const claude = httpsServer(
    {
      cert: readFileSync(`${state}/usage.crt`),
      key: readFileSync(`${state}/usage.key`),
    },
    (request, response) => {
      const slot = /^Bearer fixture-(a[123])$/u.exec(
        request.headers.authorization ?? ""
      )?.[1];
      const [path] = request.url.split("?");
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        if (!slot || request.headers.host !== host) {
          response.writeHead(404).end();
        } else if (request.method === "GET" && path === "/api/oauth/usage") {
          // An account that nobody can read: the page has given no answer since the start.
          if (existsSync(`${state}/page-away-${slot}`)) {
            response.writeHead(500).end();
            return;
          }
          json(response, {
            five_hour: shown(limits["5h"]),
            seven_day: shown(limits["7d"]),
            extra_usage: { is_enabled: false },
          });
        } else if (request.method === "GET" && path.startsWith("/api/oauth/")) {
          json(response, {
            account: { uuid: `00000000-0000-4000-8000-0000000000${slot}` },
            organization: { uuid: `00000000-0000-4000-8000-0000000001${slot}` },
          });
        } else if (request.method === "POST" && path === "/v1/messages") {
          appendFileSync(`${state}/turns-${slot}`, "1");
          answer(response, JSON.parse(Buffer.concat(chunks).toString()).model);
        } else {
          response.writeHead(404).end();
        }
      });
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
      claude.emit("connection", socket);
    }
    socket.on("readable", accept);
  }).listen(port, "127.0.0.1");
}
