// The stand-in shop over HTTP, on this machine only. Requests go to /<host>/<path> (host is www or
// account), the account the session acts as in the x-stand-in-account header. POST /control with
// { "do": "<control>", "args": [...] } changes the world, as a test does in process.
//
//   node stand-in/serve.ts 4710      then   MIGROS_STAND_IN=http://127.0.0.1:4710 pnpm dev
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text as readText } from "node:stream/consumers";

import { makeShop } from "./shop.ts";
import type { Shop } from "./shop.ts";
import { rec, text } from "./world.ts";

const reply = (
  outgoing: ServerResponse,
  status: number,
  answer: unknown,
  headers: Readonly<Record<string, string>> = {}
) => {
  outgoing.writeHead(status, {
    "content-type": "application/json",
    ...headers,
  });
  outgoing.end(
    answer === null || answer === undefined ? "" : JSON.stringify(answer)
  );
};

/** Run one of the shop's controls by name, with the arguments given. */
export const runControl = (shop: Shop, body: unknown) => {
  const { args, do: action } = rec(body);
  const control = Object.entries(shop.control).find(
    ([name]) => name === text(action)
  )?.[1];
  if (control === undefined) {
    return false;
  }
  Reflect.apply(control, undefined, Array.isArray(args) ? args : []);
  return true;
};

const answer = async (
  shop: Shop,
  incoming: IncomingMessage,
  outgoing: ServerResponse
) => {
  const url = new URL(incoming.url ?? "/", "http://127.0.0.1");
  const raw = await readText(incoming);
  const body: unknown = raw === "" ? undefined : JSON.parse(raw);
  if (incoming.method === "POST" && url.pathname === "/control") {
    const done = runControl(shop, body);
    reply(outgoing, done ? 200 : 404, { done });
    return;
  }
  const [, host = "www", ...rest] = url.pathname.split("/");
  const header = incoming.headers["x-stand-in-account"];
  const given = shop.handle({
    account: typeof header === "string" ? header : undefined,
    body,
    host,
    method: incoming.method ?? "GET",
    path: `/${rest.join("/")}`,
    query: url.searchParams,
  });
  reply(outgoing, given.status, given.body, given.headers);
};

export const serveShop = async (shop: Shop = makeShop(), port = 0) => {
  const server = createServer((incoming, outgoing) => {
    answer(shop, incoming, outgoing).catch(() => {
      reply(outgoing, 500, {
        code: "stand-in",
        message: "the stand-in failed",
      });
    });
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const bound =
    typeof address === "object" && address !== null ? address.port : port;
  return {
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
    url: `http://127.0.0.1:${bound}`,
  };
};

if (import.meta.main) {
  const { url } = await serveShop(makeShop(), Number(process.argv[2] ?? 4710));
  process.stdout.write(`stand-in shop at ${url}\n`);
}
