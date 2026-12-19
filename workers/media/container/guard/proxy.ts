// The way out of the media container for yt-dlp and every program that honours a proxy: a proxy
// that resolves each name once, checks every address it resolved to, and connects to the address
// it checked. The worker checks a link and its redirects before the tools get it, but yt-dlp fetches
// again by itself: a redirect served to GET alone, or a name that answers differently the second
// time, would otherwise reach whatever the container's network reaches. Here every connection,
// redirect hops included, goes through the same check, and nothing is resolved twice.
//
// It runs inside the container on Node alone (serve.ts), started by the worker for each job.
import { lookup as dnsLookup } from "node:dns/promises";
import { createServer, request } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { connect, isIP } from "node:net";
import type { Duplex } from "node:stream";

import { isPrivateAddress } from "./address.ts";

/** Where the proxy listens inside the container. */
export const PROXY_PORT = 3128;
export const PROXY_URL = `http://127.0.0.1:${PROXY_PORT}`;

/** Every address a name resolves to. */
export type Lookup = (host: string) => Promise<readonly string[]>;

export interface GuardOptions {
  /** The host lets this job reach private addresses (MEDIA_ALLOW_PRIVATE_ADDRESSES, not strict). */
  readonly allowPrivate: boolean;
  /** How names are resolved; the system's resolver unless a test says otherwise. */
  readonly lookup?: Lookup;
}

const systemLookup: Lookup = async (host) => {
  const found = await dnsLookup(host, { all: true });
  return found.map((entry) => entry.address);
};

type Checked =
  | { readonly ok: true; readonly address: string }
  | { readonly ok: false; readonly why: string };

const BRACKETS = /^\[|\]$/gu;

/** The one address to connect to for `host`, or why none: resolved once, every address checked. */
export const addressFor = async (
  host: string,
  options: GuardOptions
): Promise<Checked> => {
  const bare = host.replaceAll(BRACKETS, "");
  const lookup = options.lookup ?? systemLookup;
  const addresses = isIP(bare) === 0 ? await lookup(bare) : [bare];
  const [first] = addresses;
  if (first === undefined) {
    return { ok: false, why: `${bare} resolves to no address` };
  }
  const refused = options.allowPrivate
    ? undefined
    : addresses.find((address) => isPrivateAddress(address));
  return refused === undefined
    ? { address: first, ok: true }
    : { ok: false, why: `${bare} is ${refused}, not a public address` };
};

/** Headers a proxy keeps to itself, and Host, which comes from the address asked for. */
const HOP = new Set([
  "proxy-connection",
  "proxy-authorization",
  "connection",
  "host",
]);

const forwarded = (headers: IncomingMessage["headers"]) =>
  Object.fromEntries(
    Object.entries(headers).filter(([name]) => !HOP.has(name.toLowerCase()))
  );

const refuse = (response: ServerResponse, status: number, why: string) => {
  response.writeHead(status, { "content-type": "text/plain" });
  response.end(`${why}\n`);
};

/** A request for an http:// address, sent on to the address its host was checked at. */
const relay = async (
  incoming: IncomingMessage,
  response: ServerResponse,
  options: GuardOptions
) => {
  const target = URL.canParse(incoming.url ?? "")
    ? new URL(incoming.url ?? "")
    : undefined;
  if (target?.protocol !== "http:") {
    refuse(response, 400, "only absolute http:// addresses, or CONNECT");
    return;
  }
  const checked = await addressFor(target.hostname, options);
  if (!checked.ok) {
    refuse(response, 403, checked.why);
    return;
  }
  const onward = request({
    // An absolute address names its host: the Host a client sent is replaced by it (RFC 7230 5.4).
    headers: { ...forwarded(incoming.headers), host: target.host },
    host: checked.address,
    method: incoming.method,
    path: `${target.pathname}${target.search}`,
    port: target.port === "" ? 80 : Number(target.port),
    setHost: false,
  });
  onward.on("response", (answer) => {
    response.writeHead(answer.statusCode ?? 502, answer.headers);
    answer.pipe(response);
  });
  onward.on("error", () => {
    refuse(response, 502, "the site did not answer");
  });
  incoming.pipe(onward);
};

const PORT_OF = /:(?<port>\d+)$/u;

/** A CONNECT tunnel (https), opened to the address its host was checked at. */
const tunnel = async (
  incoming: IncomingMessage,
  client: Duplex,
  head: Buffer,
  options: GuardOptions
) => {
  const authority = incoming.url ?? "";
  const port = Number(PORT_OF.exec(authority)?.groups?.port ?? "443");
  const host = authority.replace(PORT_OF, "");
  const checked = await addressFor(host, options);
  if (!checked.ok) {
    client.end(`HTTP/1.1 403 Forbidden\r\n\r\n${checked.why}\n`);
    return;
  }
  const onward = connect({ host: checked.address, port });
  onward.once("connect", () => {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    onward.write(head);
    onward.pipe(client);
    client.pipe(onward);
  });
  onward.on("error", () => {
    client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  client.on("error", () => {
    onward.destroy();
  });
};

/** The proxy, not yet listening. */
export const guardProxy = (options: GuardOptions): Server => {
  const server = createServer((incoming, response) => {
    relay(incoming, response, options).catch(() => {
      refuse(response, 502, "the address could not be checked");
    });
  });
  server.on(
    "connect",
    (incoming: IncomingMessage, client: Duplex, head: Buffer) => {
      tunnel(incoming, client, head, options).catch(() => {
        client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      });
    }
  );
  return server;
};
