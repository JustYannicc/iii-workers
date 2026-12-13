// A stand-in for Migros's website, for a proof on a throwaway engine: an HTTP server on loopback
// with a sign-in form and a page to call the shop's JSON from, answering every JSON call the
// worker makes from the stand-in shop (stand-in/shop.ts) as the signed-in session's account. Every
// value is made up; nothing here reaches Migros.
//
//   node live/website.ts [port]     (4720 when left out)
//
// Then run the worker with MIGROS_WEB_URL=http://127.0.0.1:<port>, and web-sessions with
// WEB_SESSIONS_ALLOW_LOOPBACK=1. GET /__state says which JSON calls the shop received and which
// sessions this website handed out, for the proof to check; POST /__control with
// { "do": "<control>", "args": [...] } changes the shop (a price, a slot), as stand-in/serve.ts does.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { runControl } from "../stand-in/serve.ts";
import { makeShop } from "../stand-in/shop.ts";
import type { Answer } from "../stand-in/shop.ts";

/** The stand-in account's login, which the proof puts in the vault. */
export const USER = "shopper@example.com";
export const PASSWORD = "a stand-in password, not anyone's";

/** The stand-in shop's calendar, so the slots the proof books are the same every run. */
export const TODAY = "2099-06-01";
export const SLOT = "d-20990602-14";

const SESSION_COOKIE = "stand-in-session";
/** Only a request's path and query are read; the base just lets URL parse them. */
const BASE = "http://127.0.0.1";
/** The receipt's lines live on the account site; the stand-in serves both on one address. */
const ACCOUNT_PATHS = "/ma/api/";

const shop = makeShop({ today: TODAY });
const sessions = new Set<string>();
/** Every call that was not a GET, with its body, in order: what the proof checks a write sent. */
const writes: { method: string; path: string; body: unknown }[] = [];

const page = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;

const html = (res: ServerResponse, title: string, body: string) => {
  res
    .writeHead(200, { "content-type": "text/html; charset=utf-8" })
    .end(page(title, body));
};

/** A JSON answer, its body already written as text ("" for none). */
const json = (
  res: ServerResponse,
  status: number,
  body: string,
  headers: Readonly<Record<string, string>> = {}
) => {
  res
    .writeHead(status, { "content-type": "application/json", ...headers })
    .end(body);
};

/** A body as the shop's JSON: nothing for none. */
const asText = (body: Answer["body"]) =>
  body === undefined || body === null ? "" : JSON.stringify(body);

const sessionOf = (req: IncomingMessage) =>
  (req.headers.cookie ?? "")
    .split(";")
    .map((c) => c.trim().split("="))
    .find(([name]) => name === SESSION_COOKIE)?.[1];

/** The stand-in shop's one account when the session is one this website handed out. */
const accountOf = (req: IncomingMessage) => {
  const session = sessionOf(req);
  return session !== undefined && sessions.has(session) ? "default" : undefined;
};

const signInForm = (failed: boolean) =>
  `${failed ? '<p class="error">That did not work.</p>' : ""}
  <form method="post" action="/login">
    <input id="email" name="email" type="email" autocomplete="username">
    <input id="password" name="password" type="password" autocomplete="current-password">
    <button id="sign-in" type="submit">Sign in</button>
  </form>`;

const signIn = async (req: IncomingMessage, res: ServerResponse) => {
  const form = new URLSearchParams(await text(req));
  if (form.get("email") !== USER || form.get("password") !== PASSWORD) {
    res.writeHead(302, { location: "/login?failed=1" }).end();
    return;
  }
  const session = randomBytes(16).toString("hex");
  sessions.add(session);
  res
    .writeHead(302, {
      location: "/",
      "set-cookie": `${SESSION_COOKIE}=${session}; Path=/; HttpOnly`,
    })
    .end();
};

/** One of the shop's JSON calls, answered by the stand-in shop as the session's account. */
const shopCall = async (req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? "/", BASE);
  const raw = await text(req);
  const body: unknown = raw === "" ? undefined : JSON.parse(raw);
  const method = req.method ?? "GET";
  if (method !== "GET") {
    writes.push({ body, method, path: url.pathname });
  }
  const answer = shop.handle({
    account: accountOf(req),
    body,
    host: url.pathname.startsWith(ACCOUNT_PATHS) ? "account" : "www",
    method,
    path: url.pathname,
    query: url.searchParams,
  });
  json(res, answer.status, asText(answer.body), answer.headers);
};

/** What the proof checks: the shop's JSON calls in order, the writes with their bodies, the sessions handed out. */
const state = (res: ServerResponse) => {
  json(
    res,
    200,
    JSON.stringify({
      requests: shop.state.requests,
      sessions: [...sessions],
      writes,
    })
  );
};

/** One of the stand-in shop's controls, by name, with its arguments. */
const control = async (req: IncomingMessage, res: ServerResponse) => {
  const done = runControl(shop, JSON.parse(await text(req)));
  json(res, done ? 200 : 404, JSON.stringify({ done }));
};

const answer = async (req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? "/", BASE);
  const route = `${req.method} ${url.pathname}`;
  if (route === "GET /__state") {
    state(res);
    return;
  }
  if (route === "POST /__control") {
    await control(req, res);
    return;
  }
  if (route === "GET /login") {
    html(res, "Sign in", signInForm(url.searchParams.has("failed")));
    return;
  }
  if (route === "POST /login") {
    await signIn(req, res);
    return;
  }
  if (
    req.method === "GET" &&
    (req.headers.accept ?? "").includes("text/html")
  ) {
    html(res, "Migros (stand-in)", "<p>Groceries, made up.</p>");
    return;
  }
  await shopCall(req, res);
};

const serve = (port: number) =>
  createServer((req, res) => {
    answer(req, res).catch(() => {
      json(
        res,
        500,
        JSON.stringify({ code: "stand-in", message: "the stand-in failed" })
      );
    });
  }).listen(port, "127.0.0.1", () => {
    process.stdout.write(
      `stand-in Migros website on http://127.0.0.1:${port}\n`
    );
  });

// Run on its own for a proof; the proof imports the login and the slot from here.
if (import.meta.main) {
  serve(Number(process.argv[2] ?? "4720"));
}
