// A stand-in luma.com on this machine, for a proof on a scratch engine: the tests' scripted pages
// (tests/luma-site.ts) over HTTP on 127.0.0.1, with the worker started with
// LUMA_SITE_ORIGIN=http://127.0.0.1:<port> and web-sessions with WEB_SESSIONS_ALLOW_LOOPBACK=1.
// GET /__writes answers every write a session made; POST /__page?total=…&host=…&flow=… changes
// what the pages show. Nothing here is a real account.
//   node tests/stand-in.ts 4720
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { Predicate, Schema } from "effect";

import { lumaSite } from "./luma-site.ts";

const port = Number(process.argv[2] ?? "4720");
const site = lumaSite();

/** What POST /__page may change, each as a query value. */
const Patch = Schema.Struct({
  button: Schema.optionalKey(Schema.String),
  flow: Schema.optionalKey(Schema.Literals(["one-click", "form", "checkout"])),
  host: Schema.optionalKey(Schema.String),
  price: Schema.optionalKey(Schema.String),
  total: Schema.optionalKey(Schema.String),
});
const patchOf = Schema.decodeUnknownSync(Patch);

/** What the pages show now, and every write a session made on them. */
const json = (response: ServerResponse) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ page: site.page, writes: site.writes }));
};

const handle = async (request: IncomingMessage, response: ServerResponse) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  const method = request.method ?? "GET";
  if (url.pathname === "/__writes") {
    json(response);
    return;
  }
  if (url.pathname === "/__page" && method === "POST") {
    Object.assign(site.page, patchOf(Object.fromEntries(url.searchParams)));
    json(response);
    return;
  }
  const body = method === "POST" ? await text(request) : "";
  const page =
    site.pages[`${method} ${url.pathname}`] ?? site.pages[url.pathname];
  if (page === undefined) {
    response.writeHead(404, { "content-type": "text/html" });
    response.end("<h1>Not found</h1>");
    return;
  }
  const answer = Predicate.isFunction(page)
    ? page({
        account: undefined,
        form: Object.fromEntries(new URLSearchParams(body)),
        headers: {},
        method,
        origin: "https://luma.com",
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
      })
    : page;
  if (Predicate.isString(answer)) {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><html><body>${answer}</body></html>`);
    return;
  }
  if (answer.redirect !== undefined) {
    response.writeHead(303, { location: answer.redirect });
    response.end();
    return;
  }
  response.writeHead(answer.status ?? 200, { "content-type": "text/html" });
  response.end(answer.html ?? "");
};

createServer((request, response) => {
  handle(request, response).catch(() => {
    response.writeHead(500);
    response.end();
  });
}).listen(port, "127.0.0.1");
