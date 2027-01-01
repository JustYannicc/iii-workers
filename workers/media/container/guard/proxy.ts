// The only way out of the media tools' container, which has no network: a proxy that resolves
// each name once, checks every address it resolved to, and connects to the address it checked.
// The worker checks a link and its redirects before the tools get it, but yt-dlp fetches again by
// itself: a redirect served to GET alone, or a name that answers differently the second time,
// ends here. Every connection, redirect hops included, goes through the same check, and nothing is
// resolved twice.
//
// It runs on Node alone (serve.ts) on the host or in a job container, on a Unix socket the tools'
// container reaches through its forwarder (forward.ts).
import { lookup as dnsLookup } from "node:dns/promises";
import { STATUS_CODES, createServer, request } from "node:http";
import type {
  ClientRequest,
  IncomingMessage,
  Server,
  ServerResponse,
} from "node:http";
import { connect, isIP } from "node:net";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";

import { isPrivateAddress } from "./address.ts";

/** Where the proxy listens inside the container. */
export const PROXY_PORT = 3128;
export const PROXY_URL = `http://127.0.0.1:${PROXY_PORT}`;

/**
 * The reason phrase of the proxy's refusals, so a tool's error ("HTTP Error 403: Blocked Address",
 * "Tunnel connection failed: 403 Blocked Address") can be told from a site's own refusal.
 */
export const BLOCKED = "Blocked Address";

/** Connections served at once; one more is closed as soon as it arrives. */
export const MOST_CONNECTIONS = 64;

/**
 * A site connection with nothing sent or received for this long is let go, so it holds no
 * connection open: a site that stalls, or a client that stops reading its answer.
 */
const IDLE_MS = 120_000;

/** Every address a name resolves to. */
export type Lookup = (host: string) => Promise<readonly string[]>;

export interface GuardOptions {
  /** The host lets this job reach private addresses (MEDIA_ALLOW_PRIVATE_ADDRESSES, not strict). */
  readonly allowPrivate: boolean;
  /** How names are resolved; the system's resolver unless a test says otherwise. */
  readonly lookup?: Lookup;
  readonly connections?: number;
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
  // The answer names the host asked for, never the address it resolved to: whatever reads the
  // tool's error must not learn what a private name points at.
  return refused === undefined
    ? { address: first, ok: true }
    : { ok: false, why: `${bare} is not a public address` };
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

/** An answer of the proxy's own; once a site's answer has begun, the connection is cut instead. */
const refuse = (
  response: ServerResponse,
  status: number,
  why: string,
  phrase?: string
) => {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, phrase ?? STATUS_CODES[status] ?? "", {
    "content-type": "text/plain",
  });
  response.end(`${why}\n`);
};

/** A request for an http:// address, sent on to the address its host was checked at. */
const relay = async (
  incoming: IncomingMessage,
  response: ServerResponse,
  options: GuardOptions
) => {
  // Set before anything is awaited, so a client that leaves early is heard.
  const onward: ClientRequest[] = [];
  const gone: boolean[] = [];
  const cut = () => {
    gone.push(true);
    for (const site of onward) {
      site.destroy();
    }
  };
  incoming.on("error", cut);
  response.on("error", cut);
  // A client gone before the answer ended takes the site's connection with it.
  response.on("close", () => {
    if (!response.writableFinished) {
      cut();
    }
  });
  const target = URL.canParse(incoming.url ?? "")
    ? new URL(incoming.url ?? "")
    : undefined;
  if (target?.protocol !== "http:") {
    refuse(response, 400, "only absolute http:// addresses, or CONNECT");
    return;
  }
  const checked = await addressFor(target.hostname, options);
  // A client that left while the name was looked up gets no site connection.
  if (gone.length > 0) {
    return;
  }
  if (!checked.ok) {
    refuse(response, 403, checked.why, BLOCKED);
    return;
  }
  const site = request({
    // An absolute address names its host: the Host a client sent is replaced by it (RFC 7230 5.4).
    headers: { ...forwarded(incoming.headers), host: target.host },
    host: checked.address,
    method: incoming.method,
    path: `${target.pathname}${target.search}`,
    port: target.port === "" ? 80 : Number(target.port),
    setHost: false,
    timeout: IDLE_MS,
  });
  onward.push(site);
  site.on("response", (answer) => {
    // A site that resets mid-answer ends this connection, and nothing else.
    answer.on("error", () => {
      response.destroy();
    });
    try {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
    } catch {
      // A status Node will not send (below 100) or headers it refuses: no answer, both cut.
      answer.destroy();
      site.destroy();
      response.destroy();
      return;
    }
    answer.pipe(response);
  });
  // A protocol switch is not relayed: the connection is cut instead of left waiting.
  site.on("upgrade", (_answer, socket: Socket) => {
    socket.destroy();
    response.destroy();
  });
  site.on("timeout", () => {
    site.destroy();
  });
  site.on("error", () => {
    refuse(response, 502, "the site did not answer");
  });
  incoming.pipe(site);
};

const PORT_OF = /:(?<port>\d+)$/u;

/** A CONNECT tunnel (https), opened to the address its host was checked at. */
const tunnel = async (
  incoming: IncomingMessage,
  client: Duplex,
  head: Buffer,
  options: GuardOptions
) => {
  // Set before anything is awaited, so a client that leaves early is heard.
  const onward: Socket[] = [];
  const cut = () => {
    for (const site of onward) {
      site.destroy();
    }
  };
  client.on("error", cut);
  client.on("close", cut);
  const authority = incoming.url ?? "";
  const port = Number(PORT_OF.exec(authority)?.groups?.port ?? "443");
  const host = authority.replace(PORT_OF, "");
  const checked = await addressFor(host, options);
  if (!checked.ok) {
    client.end(`HTTP/1.1 403 ${BLOCKED}\r\n\r\n${checked.why}\n`);
    return;
  }
  if (client.destroyed) {
    return;
  }
  const site = connect({ host: checked.address, port, timeout: IDLE_MS });
  onward.push(site);
  let established = false;
  site.once("connect", () => {
    established = true;
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    site.write(head);
    site.pipe(client);
    client.pipe(site);
  });
  site.on("timeout", () => {
    site.destroy();
    client.destroy();
  });
  // Before the tunnel stands, the client is told; inside it, the connection is cut.
  site.on("error", () => {
    if (established) {
      client.destroy();
      return;
    }
    client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
};

/** What `keepServing` needs of the process: a place to hear of an error no handler took. */
export interface Uncaught {
  readonly on: (
    event: "uncaughtException",
    handler: (failure: Error) => void
  ) => void;
}

/**
 * The last word on an error nothing else took: it is written down and the proxy goes on, since
 * one connection's failure must not leave the job reaching nothing for the rest of its run.
 */
export const keepServing = (
  process: Uncaught,
  write: (line: string) => void
) => {
  process.on("uncaughtException", () => {
    write("guard: unexpected error while serving a connection\n");
  });
};

/** The proxy, not yet listening. */
export const guardProxy = (options: GuardOptions): Server => {
  const server = createServer((incoming, response) => {
    relay(incoming, response, options).catch(() => {
      refuse(response, 502, "the address could not be checked");
    });
  });
  server.maxConnections = options.connections ?? MOST_CONNECTIONS;
  // A client that sends what is not HTTP is cut, without an answer and without ending the proxy.
  server.on("clientError", (_failure, socket: Duplex) => {
    socket.destroy();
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
