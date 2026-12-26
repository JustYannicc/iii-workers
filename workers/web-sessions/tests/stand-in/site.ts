// A small shop to sign in to, standing in for a real site: a sign-in form, a one-time code, a
// private JSON API its own pages call, a page whose markup can change, and a captcha switch.
// Used by the tests and by the proof on a real engine; it never sees a real account.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { totp } from "iii-effect-adapters/one-time-code";

export const USER = "ada@example.com";
export const PASSWORD = "correct horse battery staple";
/** base32 of "12345678901234567890", RFC 6238's test seed. */
export const SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

export interface StandIn {
  readonly origin: string;
  /** Switches the site's behaviour while it runs. */
  readonly mode: {
    captcha: boolean;
    secondFactor: boolean;
    newMarkup: boolean;
    /** Milk costs more than it did. */
    pricier: boolean;
    /** A service fee joins the cart, outside its items, and the total with it. */
    fee: boolean;
    /**
     * Another total on the page: hidden with another amount (a template's leftover), hidden with
     * the same one (a copy for a screen reader), or shown beside the real one.
     */
    decoy: "hidden" | "copy" | "shown" | undefined;
    twoStep: boolean;
  };
  /** Ends every session, as a site does after a password change. */
  readonly signOutEveryone: () => void;
  /** Lets every app token run out; the sessions behind them stay. */
  readonly expireTokens: () => void;
  readonly requests: string[];
  /** Where `/api/tickets/away.pdf` sends a caller: a file on another host. */
  readonly away: Away;
  /** Where the home page redirects, when a test needs a real cross-origin navigation. */
  readonly redirectHome: Away;
  /** Told of each request as it arrives, before it is answered; undefined to stop. */
  readonly onRequest: (hook: ((request: string) => void) | undefined) => void;
  readonly close: () => Promise<void>;
}

/** Where the stand-in sends a caller for a file it does not hold. */
export interface Away {
  to: string | undefined;
}

/** A ticket's bytes: a PDF header and a byte no text decoding keeps. */
export const TICKET = Buffer.from([
  ...Buffer.from("%PDF-1.7\n"),
  0xff,
  0x00,
  0xfe,
]);

/** One part of a JWT. */
const part = (v: object) =>
  Buffer.from(JSON.stringify(v)).toString("base64url");

const page = (title: string, body: string, head = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;

const cookieOf = (req: IncomingMessage, name: string) =>
  (req.headers.cookie ?? "")
    .split(";")
    .map((c) => c.trim().split("="))
    .find(([k]) => k === name)?.[1];

const send = (
  res: ServerResponse,
  status: number,
  type: string,
  body: string
) => {
  res.writeHead(status, { "content-type": type });
  res.end(body);
};

const html = (res: ServerResponse, title: string, body: string, head = "") => {
  send(res, 200, "text/html; charset=utf-8", page(title, body, head));
};

const redirect = (res: ServerResponse, to: string) => {
  res.writeHead(302, { location: to });
  res.end();
};

type Route = (
  req: IncomingMessage,
  res: ServerResponse
) => Promise<void> | void;

const notFound: Route = (_req, res) => {
  send(res, 404, "text/plain", "not here");
};

/**
 * Starts the stand-in on loopback. With `control`, `POST /__mode?captcha=1&newMarkup=0&signOut=1`
 * switches it from outside the browser, for the proof on an engine.
 */
export const startStandIn = async (
  port = 0,
  control = false
): Promise<StandIn> => {
  const sessions = new Set<string>();
  const pending = new Set<string>();
  const mode: StandIn["mode"] = {
    captcha: false,
    decoy: undefined,
    fee: false,
    newMarkup: false,
    pricier: false,
    secondFactor: false,
    twoStep: false,
  };
  // Short-lived app tokens, as an OIDC single-page app holds them: renewed when a page loads.
  const tokens = new Map<string, { sid: string; exp: number }>();
  const issueToken = (sid: string) => {
    const exp = Math.floor(Date.now() / 1000) + 120;
    const jwt = `${part({ alg: "none" })}.${part({ exp, sub: "ada" })}.${randomBytes(8).toString("hex")}`;
    tokens.set(jwt, { exp, sid });
    return jwt;
  };
  const requests: string[] = [];
  const away: Away = { to: undefined };
  const redirectHome: Away = { to: undefined };
  let heard: ((request: string) => void) | undefined;
  const cart = [
    { name: "Milk", price: "1.60" },
    { name: "Bread", price: "3.20" },
  ];

  const signedIn = (req: IncomingMessage) => {
    const sid = cookieOf(req, "sid");
    return sid !== undefined && sessions.has(sid);
  };
  const newSession = (res: ServerResponse) => {
    const sid = randomBytes(18).toString("hex");
    sessions.add(sid);
    // A refresh cookie scoped to another path, as sign-in providers keep them.
    res.setHeader("set-cookie", [
      `sid=${sid}; Path=/; HttpOnly; SameSite=Lax`,
      `refresh=r-${sid}; Path=/auth; HttpOnly`,
    ]);
  };
  let rotation = 0;
  const switchMode = (url: URL, res: ServerResponse) => {
    for (const key of [
      "captcha",
      "fee",
      "newMarkup",
      "secondFactor",
      "twoStep",
    ] as const) {
      const value = url.searchParams.get(key);
      if (value !== null) {
        mode[key] = value === "1";
      }
    }
    if (url.searchParams.get("signOut") === "1") {
      sessions.clear();
    }
    send(res, 200, "application/json", JSON.stringify(mode));
  };

  const guests = new Set<string>();
  const routes = new Map<string, Route>([
    [
      // An access token the pages fetch with the SSO cookie and keep in memory only.
      "GET /auth/token",
      (req, res) => {
        const refresh = (cookieOf(req, "refresh") ?? "").replace(/^r-/u, "");
        if (!sessions.has(refresh)) {
          // How OAuth answers a refresh it will not honour (RFC 6749 5.2).
          send(res, 400, "application/json", '{"error":"invalid_grant"}');
          return;
        }
        send(
          res,
          200,
          "application/json",
          JSON.stringify({ access_token: issueToken(refresh) })
        );
      },
    ],
    [
      "GET /api/v4/me",
      (req, res) => {
        const held = tokens.get(String(req.headers["x-access"] ?? ""));
        if (
          held === undefined ||
          held.exp * 1000 < Date.now() ||
          !sessions.has(held.sid)
        ) {
          send(res, 401, "application/json", '{"error":"token"}');
          return;
        }
        send(
          res,
          200,
          "application/json",
          JSON.stringify({
            name: "Ada",
            token: String(req.headers["x-access"]),
            via: "memory",
          })
        );
      },
    ],
    [
      // A visitor's token, handed out in a response header, sent back in a request header.
      "GET /api/guest",
      (_req, res) => {
        const token = `g-${randomBytes(8).toString("hex")}`;
        guests.add(token);
        res.setHeader("leshopch", token);
        res.setHeader("access-control-expose-headers", "leshopch");
        send(res, 200, "application/json", "{}");
      },
    ],
    [
      // A session endpoint as Next.js apps answer it: the person, and an access token.
      "GET /api/auth/session",
      (req, res) => {
        if (!signedIn(req)) {
          send(res, 401, "application/json", "{}");
          return;
        }
        send(
          res,
          200,
          "application/json",
          JSON.stringify({
            accessToken: issueToken(cookieOf(req, "sid") ?? ""),
            expires: "2099-01-01T00:00:00.000Z",
            nextPageToken: "page-2",
            user: { name: "Ada" },
          })
        );
      },
    ],
    [
      // JSON served as bytes of no particular kind.
      "GET /api/blob",
      (req, res) => {
        send(
          res,
          200,
          "application/octet-stream",
          JSON.stringify({ sid: cookieOf(req, "sid") ?? "", user: "Ada" })
        );
      },
    ],
    [
      // JSON behind a guard line against hijacking, as Google's pages get it.
      "GET /api/guarded",
      (_req, res) => {
        send(res, 200, "application/json", `)]}'\n{"ok":true}`);
      },
    ],
    [
      // An endpoint that answers with a page: what comes back is not JSON.
      "GET /api/old",
      (req, res) => {
        html(
          res,
          "Old",
          `<input type="hidden" name="csrf" value="csrf-${cookieOf(req, "sid") ?? ""}">`
        );
      },
    ],
    [
      "GET /api/products",
      (req, res) => {
        if (!guests.has(String(req.headers.leshopch ?? ""))) {
          send(res, 401, "application/json", '{"error":"guest token"}');
          return;
        }
        send(
          res,
          200,
          "application/json",
          JSON.stringify({ products: ["Milk", "Bread"] })
        );
      },
    ],
    [
      // Taking an item out of the cart: a write, refused as signed out once the session ended.
      "DELETE /api/cart/milk",
      (req, res) => {
        if (!signedIn(req)) {
          send(res, 401, "application/json", '{"error":"signed out"}');
          return;
        }
        send(res, 200, "application/json", '{"removed":"milk"}');
      },
    ],
    // Giving up a place in a lesson, as asvz's member app does: the lesson in the path or the query,
    // an empty body.
    ...["/api/lessons/800001/enrollment", "/api/lessons/enrollment"].map(
      (path): [string, Route] => [
        `DELETE ${path}`,
        (req, res) => {
          if (!signedIn(req)) {
            send(res, 401, "application/json", '{"error":"signed out"}');
            return;
          }
          send(res, 200, "application/json", "{}");
        },
      ]
    ),
    [
      // A legitimate redirect that has nothing to do with signing in.
      "GET /api/moved",
      (_req, res) => {
        res.writeHead(302, {
          "content-type": "application/json",
          location: "/api/cart",
        });
        res.end('{"message":"moved to /api/cart"}');
      },
    ],
    [
      "GET /api/tickets/T1.pdf",
      (req, res) => {
        if (!signedIn(req)) {
          send(res, 401, "application/json", '{"error":"signed out"}');
          return;
        }
        res.writeHead(200, { "content-type": "application/pdf" });
        res.end(TICKET);
      },
    ],
    [
      // A ticket served from another host, as sites hand files to a storage service.
      "GET /api/tickets/away.pdf",
      (_req, res) => {
        if (away.to === undefined) {
          send(res, 404, "text/plain", "not here");
          return;
        }
        redirect(res, away.to);
      },
    ],
    [
      // Paying waits for the bank: a 3-D Secure frame the person has to answer.
      "GET /checkout",
      (req, res) => {
        if (!signedIn(req)) {
          redirect(res, "/login");
          return;
        }
        html(
          res,
          "Pay",
          '<div class="tds-frame" style="width:400px;height:300px">Confirm in your banking app</div>'
        );
      },
    ],
    [
      // A bot wall answering instead of the site.
      "GET /api/walled",
      (_req, res) => {
        res.setHeader("cf-mitigated", "challenge");
        send(res, 403, "text/html", "<html>Just a moment...</html>");
      },
    ],
    [
      // Two-step sign-in, as SWITCH edu-ID does it: the user first, the password next.
      "POST /login/user",
      async (req, res) => {
        const form = new URLSearchParams(await text(req));
        html(
          res,
          "Password",
          `<form method="post" action="/login">
            <input type="hidden" name="email" value="${(form.get("email") ?? "").replaceAll('"', "")}">
            <input id="pw" name="pw" type="password" autocomplete="current-password">
            <button type="submit">Sign in</button>
          </form>`
        );
      },
    ],
    [
      // An API that takes only the short-lived app token.
      "GET /api/v3/me",
      (req, res) => {
        const bearer = (req.headers.authorization ?? "").replace(
          /^Bearer /u,
          ""
        );
        const held = tokens.get(bearer);
        if (
          held === undefined ||
          held.exp * 1000 < Date.now() ||
          !sessions.has(held.sid)
        ) {
          send(res, 401, "application/json", '{"error":"token"}');
          return;
        }
        send(
          res,
          200,
          "application/json",
          JSON.stringify({ name: "Ada", via: "oidc" })
        );
      },
    ],
    [
      // The site's API on another host: a bearer token its pages keep in localStorage, and a
      // fixed client header, as many web apps send.
      "GET /api/v2/me",
      (req, res) => {
        const bearer = (req.headers.authorization ?? "").replace(
          /^Bearer tok-/u,
          ""
        );
        if (!sessions.has(bearer) || req.headers["client-id"] !== "shop-web") {
          send(res, 401, "application/json", '{"error":"no token"}');
          return;
        }
        send(
          res,
          200,
          "application/json",
          JSON.stringify({ name: "Ada", via: "api" })
        );
      },
    ],
    [
      "GET /api/limited",
      (_req, res) => {
        res.setHeader("retry-after", "7");
        send(res, 429, "application/json", '{"error":"slow down"}');
      },
    ],
    [
      "GET /",
      (req, res) => {
        if (redirectHome.to !== undefined) {
          redirect(res, redirectHome.to);
          return;
        }
        // Signed out, the home page carries a sign-in box in its header, as many shops do.
        const box = signedIn(req)
          ? ""
          : '<form method="post" action="/login"><input id="pw" name="pw" type="password"></form>';
        html(
          res,
          "Shop",
          `${box}<a href="/cart">Cart</a> <a href="/login">Sign in</a> <h1 class="title">Fresh today</h1>`
        );
      },
    ],
    [
      "GET /login",
      (_req, res) => {
        if (mode.twoStep) {
          html(
            res,
            "Sign in",
            `<form method="post" action="/login/user">
              <input id="email" name="email" autocomplete="username">
              <button id="next" type="submit">Next</button>
            </form>`
          );
          return;
        }
        html(
          res,
          "Sign in",
          `<form method="post" action="/login">
            <input id="email" name="email" autocomplete="username">
            <input id="pw" name="pw" type="password" autocomplete="current-password">
            <button type="submit">Sign in</button>
          </form>`
        );
      },
    ],
    [
      "POST /login",
      async (req, res) => {
        const form = new URLSearchParams(await text(req));
        if (form.get("email") !== USER || form.get("pw") !== PASSWORD) {
          redirect(res, "/login?failed=1");
          return;
        }
        if (mode.secondFactor) {
          const pre = randomBytes(12).toString("hex");
          pending.add(pre);
          res.setHeader("set-cookie", `pre=${pre}; Path=/; HttpOnly`);
          redirect(res, "/code");
          return;
        }
        newSession(res);
        redirect(res, "/account");
      },
    ],
    [
      "GET /code",
      (_req, res) => {
        html(
          res,
          "Code",
          `<form method="post" action="/code">
            <input id="otp" name="otp" autocomplete="one-time-code" inputmode="numeric">
            <button id="verify" type="submit">Verify</button>
          </form>`
        );
      },
    ],
    [
      "POST /code",
      async (req, res) => {
        const pre = cookieOf(req, "pre");
        const form = new URLSearchParams(await text(req));
        const now = Date.now();
        const ok = [now, now - 30_000].some(
          (t) => totp(SEED, t) === form.get("otp")
        );
        if (pre === undefined || !pending.has(pre) || !ok) {
          redirect(res, "/code?failed=1");
          return;
        }
        pending.delete(pre);
        newSession(res);
        redirect(res, "/account");
      },
    ],
    [
      "GET /account",
      (req, res) => {
        if (!signedIn(req)) {
          redirect(res, "/login");
          return;
        }
        // The site keeps a token of its own in localStorage, as many web apps do, and a
        // short-lived one in sessionStorage, renewed on every page load, as an OIDC app does.
        const sid = cookieOf(req, "sid") ?? "";
        const token = `tok-${sid}`;
        const oidc = JSON.stringify({ access_token: issueToken(sid) });
        html(
          res,
          "Account",
          `<div data-user>Ada</div><meta name="csrf-token" content="csrf-meta-${sid}"><script id="__NEXT_DATA__" type="application/json">{"props":{"token":"nd-${sid}"}}</script><a class="magic-link" href="/login?token=ml${randomBytes(8).toString("hex")}">Sign in on another device</a><form id="profile"><input type="hidden" name="csrf" value="csrf-${sid}"><input type="password" name="pw" value="hunter2-${sid}"><input name="nick" value="ada"><label><input type="checkbox" name="share" checked> Share with my network</label></form><script>localStorage.setItem("app-token", ${JSON.stringify(token)});sessionStorage.setItem("oidc.user", ${JSON.stringify(oidc)});</script>`,
          `<script>window.__boot = {"token":"hd-${sid}"}</script>`
        );
      },
    ],
    [
      "GET /cart",
      (req, res) => {
        if (!signedIn(req)) {
          redirect(res, "/login");
          return;
        }
        const item = mode.newMarkup ? "basket-line" : "cart-item";
        // A cookie the site turns over on every load: spent once read.
        rotation += 1;
        res.setHeader("set-cookie", `rot=${rotation}; Path=/`);
        const partner = `http://${(req.headers.host ?? "").replace("127.0.0.1", "localhost")}/`;
        const priceOf = (i: { name: string; price: string }) =>
          mode.pricier && i.name === "Milk" ? "1.90" : i.price;
        const cents =
          cart.reduce(
            (sum, i) => sum + Math.round(Number(priceOf(i)) * 100),
            0
          ) + (mode.fee ? 50 : 0);
        html(
          res,
          "Cart",
          `${cart
            .map(
              (i) =>
                `<div class="${item}"><span class="name">${i.name}</span> <span class="price">${priceOf(i)}</span></div>`
            )
            .join("")}${mode.fee ? '<p class="fee">Service fee 0.50</p>' : ""}${
            mode.decoy === undefined
              ? ""
              : `<p class="total" data-currency="USD"${mode.decoy === "shown" ? "" : " hidden"}>${mode.decoy === "copy" ? (cents / 100).toFixed(2) : "0.01"}</p>`
          }<p class="total" data-currency="USD">${(cents / 100).toFixed(2)}</p><a id="checkout" href="/checkout">Checkout</a> <a id="partner" href="${partner}">Partner</a>`
        );
      },
    ],
    [
      "GET /api/cart",
      (req, res) => {
        if (!signedIn(req)) {
          send(res, 401, "application/json", '{"error":"signed out"}');
          return;
        }
        res.setHeader("set-cookie", `seen=${Date.now()}; Path=/`);
        send(res, 200, "application/json", JSON.stringify({ items: cart }));
      },
    ],
    [
      "GET /api/me",
      (req, res) => {
        if (!signedIn(req)) {
          send(res, 401, "application/json", '{"error":"signed out"}');
          return;
        }
        // Echoes the session cookie, as a careless endpoint might: it must come back withheld.
        send(
          res,
          200,
          "application/json",
          JSON.stringify({ name: "Ada", sid: cookieOf(req, "sid") })
        );
      },
    ],
  ]);
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    requests.push(`${req.method} ${url.pathname}`);
    heard?.(`${req.method} ${url.pathname}`);
    if (control && req.method === "POST" && url.pathname === "/__mode") {
      switchMode(url, res);
      return;
    }
    if (mode.captcha && url.pathname !== "/api/cart") {
      html(
        res,
        "Check",
        '<div class="g-recaptcha" style="width:300px;height:80px">I am not a robot</div>'
      );
      return;
    }
    const route = routes.get(`${req.method} ${url.pathname}`) ?? notFound;
    await route(req, res);
  };

  const server = createServer((req, res) => {
    void handle(req, res);
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const actual =
    typeof address === "object" && address !== null ? address.port : port;
  return {
    close: async () => {
      const closed = once(server, "close");
      server.closeAllConnections();
      server.close();
      await closed;
    },
    away,
    redirectHome,
    mode,
    onRequest: (hook) => {
      heard = hook;
    },
    origin: `http://127.0.0.1:${actual}`,
    requests,
    expireTokens: () => {
      tokens.clear();
    },
    signOutEveryone: () => {
      sessions.clear();
    },
  };
};

/** The site's description, as a service worker would write it. */
/** The same server under another name: the site's API host. */
export const apiOriginOf = (origin: string) =>
  origin.replace("127.0.0.1", "localhost");

export const describeStandIn = (origin: string) => ({
  apis: [
    {
      auth: [
        {
          area: "session" as const,
          field: "access_token",
          header: "authorization",
          origin,
          prefix: "Bearer ",
          storage: "oidc.user",
        },
        {
          header: "x-access",
          token: { method: "GET" as const, path: "/auth/token" },
        },
      ],
      origin,
    },
    {
      auth: [
        {
          header: "authorization",
          origin,
          prefix: "Bearer ",
          storage: "app-token",
        },
        {
          header: "x-access",
          token: { method: "GET" as const, origin, path: "/auth/token" },
        },
        {
          header: "leshopch",
          token: {
            from_header: "leshopch",
            method: "GET" as const,
            origin,
            path: "/api/guest",
          },
        },
      ],
      headers: { "client-id": "shop-web" },
      origin: apiOriginOf(origin),
    },
  ],
  endpoints: [
    // Its pages send a peer id with the cart; a caller may set it.
    { headers: ["peer-id"], method: "GET" as const, path: "/api/cart" },
    { method: "GET" as const, path: "/api/blob" },
    { method: "GET" as const, path: "/api/me" },
    { method: "GET" as const, path: "/api/limited" },
    { method: "GET" as const, path: "/api/v3/me" },
    { method: "GET" as const, path: "/api/walled" },
    { method: "GET" as const, path: "/api/tickets/*" },
    { method: "GET" as const, path: "/api/moved" },
    { method: "GET" as const, path: "/api/guarded" },
    { method: "GET" as const, path: "/api/auth/session" },
    { method: "GET" as const, path: "/api/old" },
    { method: "GET" as const, path: "/auth/token" },
    { method: "GET" as const, path: "/api/guest" },
    { method: "GET" as const, origin: apiOriginOf(origin), path: "/api/v4/me" },
    { method: "GET" as const, path: "/api/v4/me" },
    {
      method: "GET" as const,
      origin: apiOriginOf(origin),
      path: "/api/products",
    },
    { method: "DELETE" as const, path: "/api/**" },
    { method: "GET" as const, origin: apiOriginOf(origin), path: "/api/v2/me" },
  ],
  id: "stand-in",
  name: "Stand-in Shop",
  origins: [origin],
  pace_ms: 250,
  pages: ["/", "/cart", "/account"],
  sign_in: {
    code: { css: "#otp", submit: "#verify" },
    next: "#next",
    password: "#pw",
    path: "/login",
    submit: "button[type=submit]",
    username: "#email",
  },
  signed_in: { css: "[data-user]", path: "/account" },
  trouble: { payment_confirmation: [".tds-frame"] },
});

// Run on its own for a proof: `node tests/stand-in/site.ts 4719 --second-factor`.
if (import.meta.main) {
  const site = await startStandIn(Number(process.argv[2] ?? 4719), true);
  site.mode.secondFactor = process.argv.includes("--second-factor");
  console.log(`stand-in at ${site.origin}`);
}
