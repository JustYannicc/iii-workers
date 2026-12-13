// A stand-in for Audible's website, for a proof on a throwaway engine: an HTTP server on loopback
// with a sign-in form, the account overview, the credits page and the purchase history, whose
// Return button opens a return form, marked up the way `src/web.ts` reads them. Every value is
// made up; nothing here reaches Audible or Amazon.
//
//   node live/website.ts [port]     (4711 when left out)
//
// Then run the worker with AUDIBLE_WEB_URL=http://127.0.0.1:<port>, and web-sessions with
// WEB_SESSIONS_ALLOW_LOOPBACK=1. GET /__state says what was returned and which sessions it
// handed out, for the proof to check; POST /__refund?amount=<n> makes the return form show
// another refund from then on (no amount: the purchase's own again).
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { REASONS as WORDED } from "../src/contracts.ts";

/** The stand-in account's login, which the proof puts in the vault. */
export const USER = "listener@example.com";
export const PASSWORD = "a stand-in password, not anyone's";

/** The purchases in the stand-in's history, with what a return of each gives back. */
export const PURCHASES = [
  {
    asin: "B0EXAMPLE1",
    paid: "1 Credit",
    refund: { amount: "1", currency: "Credit" },
    title: "The Quiet Harbour",
  },
  {
    asin: "B0EXAMPLE2",
    paid: "$14.95",
    refund: { amount: "14.95", currency: "USD" },
    title: "Lanterns Over Fenwick",
  },
] as const;

export const CREDITS = 3;

type Purchase = (typeof PURCHASES)[number];

/** The return form's reasons, worded as the worker words them. */
const REASONS: readonly string[] = Object.values(WORDED);

const SESSION_COOKIE = "stand-in-session";

/** Only a request's path and query are read; the base just lets URL parse them. */
const BASE = "http://127.0.0.1";

const sessions = new Set<string>();
const returned: { asin: string; reason: string; refund: string }[] = [];
/** A refund amount the proof set, shown on every return form instead of the purchase's own. */
let refundShown: string | undefined;

const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const page = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

const html = (res: ServerResponse, title: string, body: string) => {
  res
    .writeHead(200, { "content-type": "text/html; charset=utf-8" })
    .end(page(title, body));
};

const redirect = (res: ServerResponse, to: string) => {
  res.writeHead(302, { location: to }).end();
};

const sessionOf = (req: IncomingMessage) =>
  (req.headers.cookie ?? "")
    .split(";")
    .map((c) => c.trim().split("="))
    .find(([name]) => name === SESSION_COOKIE)?.[1];

const signedIn = (req: IncomingMessage) => {
  const session = sessionOf(req);
  return session !== undefined && sessions.has(session);
};

/** The header every signed-in page carries: what web-sessions checks for. */
const header =
  '<nav><a href="/account/overview">Account</a> <a href="/signout">Sign out</a></nav>';

const signInForm = (failed: boolean) =>
  `${failed ? '<p class="error">That did not work.</p>' : ""}
  <form method="post" action="/signin">
    <input id="email" name="email" type="email" autocomplete="username">
    <input id="password" name="password" type="password" autocomplete="current-password">
    <button id="sign-in" type="submit">Sign in</button>
  </form>`;

const isReturned = (asin: string) => returned.some((r) => r.asin === asin);

const refundOf = (bought: Purchase) => ({
  amount: refundShown ?? bought.refund.amount,
  currency: bought.refund.currency,
});

/** One purchase's row: its title, what was paid, and a Return button that opens the form. */
const row = ({ asin, paid, title }: Purchase) =>
  `<div class="purchase-history-row" data-asin="${asin}">
    <span class="purchase-title">${escape(title)}</span>
    <span class="purchase-price">${escape(paid)}</span>
    ${
      isReturned(asin)
        ? '<span class="returned">Returned</span>'
        : `<form method="post" action="/account/return-form">
        <input type="hidden" name="asin" value="${asin}">
        <button class="return-title" type="submit">Return this title</button>
      </form>`
    }
  </div>`;

const history = (confirmation: string | undefined) =>
  `${header}<h1>Purchase history</h1>
  ${confirmation === undefined ? "" : `<p class="return-confirmation">${escape(confirmation)}</p>`}
  ${PURCHASES.map(row).join("")}`;

/** The return form: the reason, what comes back, and the button that returns the book. */
const returnForm = (bought: Purchase) => {
  const refund = refundOf(bought);
  return `${header}<h1>Return ${escape(bought.title)}</h1>
  <form method="post" action="/account/return">
    <input type="hidden" name="asin" value="${bought.asin}">
    <label for="return-reason">Why are you returning it?</label>
    <select id="return-reason" name="reason">
      ${REASONS.map((reason) => `<option>${escape(reason)}</option>`).join("")}
    </select>
    <p class="return-refund">You get back <span class="amount">${escape(refund.amount)}</span> <span class="currency">${escape(refund.currency)}</span></p>
    <button id="confirm-return" type="submit">Confirm return</button>
  </form>`;
};

type Handler = (
  req: IncomingMessage,
  res: ServerResponse
) => Promise<void> | void;

const signedInOnly =
  (handler: Handler): Handler =>
  async (req, res) => {
    if (signedIn(req)) {
      await handler(req, res);
      return;
    }
    redirect(res, "/signin");
  };

/** The purchase a form names that can still be returned. */
const returnable = (form: URLSearchParams) => {
  const asin = form.get("asin") ?? "";
  return isReturned(asin) ? undefined : PURCHASES.find((p) => p.asin === asin);
};

const routes = new Map<string, Handler>(
  Object.entries({
    "GET /": (req, res) => {
      html(
        res,
        "Audible stand-in",
        `${signedIn(req) ? header : '<a href="/signin">Sign in</a>'}<h1>Stand-in</h1>`
      );
    },
    "GET /__state": (_req, res) => {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ returned, sessions: [...sessions] }));
    },
    "GET /account/credits": signedInOnly((_req, res) => {
      html(
        res,
        "Credits",
        `${header}<h1>Credits</h1><p>You have <span class="credits-balance">${CREDITS} credits</span>.</p>`
      );
    }),
    "GET /account/overview": signedInOnly((_req, res) => {
      html(res, "Account", `${header}<h1>Account details</h1>`);
    }),
    "GET /account/purchase-history": signedInOnly((_req, res) => {
      html(res, "Purchase history", history(undefined));
    }),
    "GET /signin": (req, res) => {
      const failed = new URL(req.url ?? "/", BASE).searchParams.has("failed");
      html(res, "Sign in", signInForm(failed));
    },
    "GET /signout": (req, res) => {
      sessions.delete(sessionOf(req) ?? "");
      redirect(res, "/signin");
    },
    "POST /__refund": (req, res) => {
      const amount = new URL(req.url ?? "/", BASE).searchParams.get("amount");
      refundShown = amount === null || amount === "" ? undefined : amount;
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ refund: refundShown ?? null }));
    },
    "POST /account/return": signedInOnly(async (req, res) => {
      const form = new URLSearchParams(await text(req));
      const reason = form.get("reason") ?? "";
      const bought = returnable(form);
      if (bought === undefined || !REASONS.includes(reason)) {
        res.writeHead(400).end("Cannot return that");
        return;
      }
      const refund = refundOf(bought);
      returned.push({
        asin: bought.asin,
        reason,
        refund: `${refund.amount} ${refund.currency}`,
      });
      process.stdout.write(`returned ${bought.asin} (${reason})\n`);
      html(
        res,
        "Purchase history",
        history(
          `${bought.title} was returned. ${refund.amount} ${refund.currency} is back on your account.`
        )
      );
    }),
    "POST /account/return-form": signedInOnly(async (req, res) => {
      const bought = returnable(new URLSearchParams(await text(req)));
      if (bought === undefined) {
        res.writeHead(400).end("Cannot return that");
        return;
      }
      html(res, "Return a title", returnForm(bought));
    }),
    "POST /signin": async (req, res) => {
      const form = new URLSearchParams(await text(req));
      if (form.get("email") !== USER || form.get("password") !== PASSWORD) {
        redirect(res, "/signin?failed=1");
        return;
      }
      const session = randomBytes(16).toString("hex");
      sessions.add(session);
      res.setHeader(
        "set-cookie",
        `${SESSION_COOKIE}=${session}; Path=/; HttpOnly`
      );
      redirect(res, "/account/overview");
    },
  })
);

const serve = (port: number) =>
  createServer((req, res) => {
    const path = new URL(req.url ?? "/", BASE).pathname;
    const handler = routes.get(`${req.method} ${path}`);
    process.stdout.write(`${req.method} ${path}\n`);
    if (handler === undefined) {
      res.writeHead(404).end("Not found");
      return;
    }
    void Promise.resolve(handler(req, res)).catch(() => {
      res.writeHead(500).end();
    });
  }).listen(port, "127.0.0.1", () => {
    process.stdout.write(
      `stand-in Audible website on http://127.0.0.1:${port}\n`
    );
  });

// Run on its own for a proof; the proof imports the login and purchases from here.
if (import.meta.main) {
  serve(Number(process.argv[2] ?? "4711"));
}
