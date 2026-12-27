// A service's website as its tests script it: each origin of the description served on
// 127.0.0.1, every request recorded, each page an answer or a function of the request, so a click
// can change what the next page shows. Used by `web-sessions/testing`; the worker never loads it.
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { Option, Predicate, Schema } from "effect";
import type { Types } from "effect";

/** The cookie a connected account's session carries: its value is the account's name. */
export const SESSION_COOKIE = "session";

/** One request the scripted site received, as its pages see it. */
export interface SiteRequest {
  readonly method: string;
  /** The origin as the site's description names it, not the local address it was served on. */
  readonly origin: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  /** The fields of a submitted form; empty for anything else. */
  readonly form: Readonly<Record<string, string>>;
  /** The body as JSON, when it is JSON. */
  readonly json?: unknown;
  /** The request's headers in lower case, without its cookies. */
  readonly headers: Readonly<Record<string, string>>;
  /** The account whose session the request carries; undefined signed out. */
  readonly account: string | undefined;
}

/** What a page answers: HTML (a string), or a status with HTML, JSON or a redirect. */
export type Answer =
  | string
  | {
      readonly status?: number;
      readonly html?: string;
      readonly json?: unknown;
      /** A path, or an address on one of the description's origins. */
      readonly redirect?: string;
      readonly headers?: Readonly<Record<string, string>>;
      /** Without leave for another origin's page to read it (CORS): its cookies are set all the same. */
      readonly unreadable?: true;
      /** Cut off after its headers: its cookies are set, and nobody gets the rest. */
      readonly cut?: true;
    };

/** Marks an answer another origin's page may not read, for the stand-in browser. */
export const UNREADABLE = "x-stand-in-unreadable";

/**
 * The site's pages, by path on the description's first origin (`/cart`), or by address on
 * another of its origins (`https://api.example.com/v1/cart`), either one optionally led by a
 * method (`POST /order`), which wins over the same key without one.
 */
export type Pages = Readonly<
  Record<string, Answer | ((request: SiteRequest) => Answer)>
>;

export interface ScriptedSite {
  /** Each origin of the description, by the local address that serves it. */
  readonly originAt: ReadonlyMap<string, string>;
  /** The local address serving each origin of the description. */
  readonly addressOf: ReadonlyMap<string, string>;
  readonly close: () => Promise<void>;
}

const JsonText = Schema.fromJsonString(Schema.Unknown);

const page = (body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;

const cookieOf = (req: IncomingMessage, name: string) =>
  (req.headers.cookie ?? "")
    .split(";")
    .map((c) => c.trim().split("="))
    .find(([k]) => k === name)?.[1];

const headersOf = (req: IncomingMessage) =>
  Object.fromEntries(
    Object.entries(req.headers).flatMap(([name, value]) =>
      name === "cookie" || value === undefined
        ? []
        : [[name, Array.isArray(value) ? value.join(", ") : value]]
    )
  );

/** The request as a page sees it, its body read. */
const requestOf = async (
  req: IncomingMessage,
  origin: string,
  accountOf: (session: string | undefined) => string | undefined
): Promise<SiteRequest> => {
  const url = new URL(req.url ?? "/", origin);
  const body = await text(req);
  const type = req.headers["content-type"] ?? "";
  const json = type.includes("json")
    ? Option.getOrUndefined(Schema.decodeUnknownOption(JsonText)(body))
    : undefined;
  const request: Types.Mutable<SiteRequest> = {
    account: accountOf(cookieOf(req, SESSION_COOKIE)),
    form: type.includes("application/x-www-form-urlencoded")
      ? Object.fromEntries(new URLSearchParams(body))
      : {},
    headers: headersOf(req),
    method: req.method ?? "GET",
    origin,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
  };
  if (json !== undefined) {
    request.json = json;
  }
  return request;
};

/** Sends an answer, an address on a described origin rewritten to the one serving it. */
const answer = (
  res: ServerResponse,
  given: Answer | undefined,
  local: (address: string) => string
) => {
  if (given === undefined) {
    res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
    res.end(page("<h1>Not found</h1>"));
    return;
  }
  const a = Predicate.isString(given) ? { html: given } : given;
  const headers =
    a.unreadable === true
      ? { ...a.headers, [UNREADABLE]: "1" }
      : { ...a.headers };
  if (a.redirect !== undefined) {
    res.writeHead(a.status ?? 302, { ...headers, location: local(a.redirect) });
    res.end();
    return;
  }
  if (a.cut === true) {
    res.writeHead(a.status ?? 200, { ...headers, "content-length": "2" });
    res.write("{", () => {
      res.destroy();
    });
    return;
  }
  const json = a.json !== undefined;
  res.writeHead(a.status ?? 200, {
    "content-type": json
      ? "application/json; charset=utf-8"
      : "text/html; charset=utf-8",
    ...headers,
  });
  res.end(json ? JSON.stringify(a.json) : page(a.html ?? ""));
};

/**
 * Serves `origins` (the description's, its first one first) on 127.0.0.1, one server each,
 * answering from `pages` and recording every request in `seen`.
 */
export const serveSite = async (
  origins: readonly string[],
  pages: Pages,
  seen: SiteRequest[],
  accountOf: (session: string | undefined) => string | undefined
): Promise<ScriptedSite> => {
  const [first] = origins;
  const originAt = new Map<string, string>();
  const addressOf = new Map<string, string>();
  const toLocal = (address: string) => {
    if (!URL.canParse(address)) {
      return address;
    }
    const { origin } = new URL(address);
    const at = addressOf.get(origin);
    return at === undefined ? address : `${at}${address.slice(origin.length)}`;
  };
  const lookup = (r: SiteRequest) => {
    const at = r.origin === first ? r.path : `${r.origin}${r.path}`;
    const found = pages[`${r.method} ${at}`] ?? pages[at];
    return Predicate.isFunction(found) ? found(r) : found;
  };
  const handle = async (
    req: IncomingMessage,
    res: ServerResponse,
    origin: string
  ) => {
    try {
      const r = await requestOf(req, origin, accountOf);
      seen.push(r);
      answer(res, lookup(r), toLocal);
    } catch (error) {
      // A page that throws is a broken page, as a site's own error page would be.
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(error));
    }
  };
  const servers = await Promise.all(
    origins.map(async (origin) => {
      const server = createServer((req, res) => {
        // handle answers every failure itself: it never rejects.
        void handle(req, res, origin);
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      // A test that forgets `close` still ends.
      server.unref();
      const { port } = Schema.decodeUnknownSync(
        Schema.Struct({ port: Schema.Int })
      )(server.address());
      originAt.set(`http://127.0.0.1:${port}`, origin);
      addressOf.set(origin, `http://127.0.0.1:${port}`);
      return server;
    })
  );
  return {
    close: async () => {
      await Promise.all(
        servers.map(async (server) => {
          server.closeAllConnections();
          server.close();
          await once(server, "close");
        })
      );
    },
    addressOf,
    originAt,
  };
};
