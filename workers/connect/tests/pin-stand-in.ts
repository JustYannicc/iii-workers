// A stand-in for plex.tv's sign-in by code, on loopback: it hands out a code (POST /api/v2/pins),
// answers polls (GET /api/v2/pins/{id}) with no token until the person confirms, and says who the
// token is (GET /api/v2/user). Every request must carry the client and product headers.
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Schema } from "effect";

import type { Service } from "../src/contracts.ts";

const readPort = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));

export const TOKEN = "stand-in-plex-token-0123456789";
export const CODE = "ABCD";
/** The first code's id; each later one's is the next number. */
export const PIN_ID = "4242";

export interface PinStandIn {
  readonly url: string;
  /** The person confirmed the code at the service: the next poll carries the token. */
  confirmed: boolean;
  /** The codes the person confirmed one by one, by their order from 0. */
  readonly confirmedOne: Set<number>;
  /** The token the service accepts now; a sign-in elsewhere can revoke it. */
  accepted: string | undefined;
  /** Polls whose connection is dropped before any answer, as a network that fails would. */
  dropPolls: number;
  /** The start's answer nested past what connect reads with certainty. */
  deepStart: boolean;
  /** How long it takes to give a code. */
  startAfterMs: number;
  /** The status the next polls answer with, and its Retry-After, instead of the pin's state. */
  pollAs: { status: number; retryAfter?: number; times: number } | undefined;
  /** Who confirms the code. */
  person: { readonly uuid: string; readonly username: string };
  /** The servers the account reaches, each with its own token: the test may add one. */
  readonly items: StandInItem[];
  /** Servers /api/resources and /api/v2/devices list and the declared list does not. */
  readonly olderOnly: StandInItem[];
  /** Headers /api/resources and /api/v2/devices answer with, their content type included. */
  readonly olderHeaders: Record<string, string>;
  /** What /api/resources and /api/v2/devices answer instead of their lists, when set. */
  olderBody: string | undefined;
  /** The status /api/v2/note and /api/v2/devices answer with. */
  olderStatus: number;
  /** Every request's method, path and the client and token headers it came with. */
  readonly seen: {
    readonly what: string;
    readonly client: string | undefined;
    readonly product: string | undefined;
    readonly token: string | undefined;
  }[];
  readonly close: () => Promise<void>;
}

const header = (request: IncomingMessage, name: string) => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

type Body = Readonly<Record<string, string | number | null>>;

const json = (response: ServerResponse, status: number, body: Body) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

/** A server the account reaches, with its own token, as plex.tv lists it. */
export const ITEM_TOKEN = "stand-in-server-token-0123456789";

export interface StandInItem {
  readonly id: string;
  readonly token: string;
  /** The attribute the older list puts its token under: accessToken unless said. */
  readonly field?: string;
}

/**
 * The servers the account reaches: as JSON at the declared list, and in XML at Plex's older
 * /api/resources and as JSON at /api/v2/devices, each with its own token. Whether it answered.
 */
const servesItems = (
  stand: Pick<
    PinStandIn,
    | "accepted"
    | "items"
    | "olderBody"
    | "olderHeaders"
    | "olderOnly"
    | "olderStatus"
  >,
  request: IncomingMessage,
  url: URL,
  response: ServerResponse,
  token: string | undefined
): boolean => {
  if (
    request.method !== "GET" ||
    token === undefined ||
    token !== stand.accepted
  ) {
    return false;
  }
  if (url.pathname === "/api/v2/resources") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify(
        stand.items.map((item) => ({
          accessToken: item.token,
          clientIdentifier: item.id,
          connections: [],
          name: `Server ${item.id}`,
          owned: false,
          provides: "server",
          publicAddress: "203.0.113.9",
        }))
      )
    );
    return true;
  }
  // A redirect to another path, which a caller must not be led to.
  if (url.pathname === "/api/v2/moved") {
    response.writeHead(302, { location: "/api/v2/note?moved=1" });
    response.end();
    return true;
  }
  // Whatever the test answers, as JSON, at a path a service may declare it keeps fields of.
  if (url.pathname === "/api/v2/note") {
    response.writeHead(stand.olderStatus, {
      "content-type": "application/json",
      ...stand.olderHeaders,
    });
    response.end(stand.olderBody ?? "{}");
    return true;
  }
  // The same servers as JSON at another path, as plex.tv's devices list holds them.
  if (url.pathname === "/api/v2/devices") {
    response.writeHead(stand.olderStatus, {
      "content-type": "application/json",
      ...stand.olderHeaders,
    });
    response.end(
      stand.olderBody ??
        JSON.stringify(
          [...stand.items, ...stand.olderOnly].map((item) => ({
            clientIdentifier: item.id,
            [item.field ?? "accessToken"]: item.token,
          }))
        )
    );
    return true;
  }
  if (url.pathname === "/api/resources") {
    const devices = [...stand.items, ...stand.olderOnly].map(
      (item) =>
        `<Device clientIdentifier="${item.id}" ${item.field ?? "accessToken"}="${item.token}"/>`
    );
    response.writeHead(200, {
      "content-type": "application/xml",
      ...stand.olderHeaders,
    });
    response.end(
      stand.olderBody ?? `<MediaContainer>${devices.join("")}</MediaContainer>`
    );
    return true;
  }
  return false;
};

/** A poll answered as the test asked instead of with the pin's state: whether it was. */
const misbehaves = (
  stand: Pick<PinStandIn, "dropPolls" | "pollAs">,
  request: IncomingMessage,
  response: ServerResponse
): boolean => {
  if (stand.dropPolls > 0) {
    stand.dropPolls -= 1;
    request.socket.destroy();
    return true;
  }
  const forced = stand.pollAs;
  if (forced === undefined || forced.times <= 0) {
    return false;
  }
  forced.times -= 1;
  response.setHeader("content-type", "application/json");
  if (forced.retryAfter !== undefined) {
    response.setHeader("retry-after", String(forced.retryAfter));
  }
  response.writeHead(forced.status);
  response.end("{}");
  return true;
};

/** Who signed in, and whether their watch state syncs, for the token accepted: whether it answered. */
const servesAccount = (
  stand: Pick<PinStandIn, "accepted" | "person">,
  request: IncomingMessage,
  url: URL,
  response: ServerResponse,
  token: string | undefined
): boolean => {
  if (request.method !== "GET") {
    return false;
  }
  if (
    url.pathname === "/api/v2/user/view_state_sync" &&
    token === stand.accepted
  ) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ consent: true }));
    return true;
  }
  if (url.pathname !== "/api/v2/user") {
    return false;
  }
  if (token === undefined || token !== stand.accepted) {
    json(response, 401, { error: "unauthorized" });
    return true;
  }
  json(response, 200, { ...stand.person, authToken: token });
  return true;
};

export const startPinStandIn = async (): Promise<PinStandIn> => {
  const stand: Omit<PinStandIn, "close" | "url"> = {
    accepted: TOKEN,
    confirmed: false,
    confirmedOne: new Set(),
    deepStart: false,
    startAfterMs: 0,
    dropPolls: 0,
    items: [{ id: "rented", token: ITEM_TOKEN }],
    olderBody: undefined,
    olderStatus: 200,
    olderHeaders: {},
    olderOnly: [],
    pollAs: undefined,
    person: { username: "someone", uuid: "plex-person-1" },
    seen: [],
  };
  let given = 0;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const client = header(request, "x-plex-client-identifier");
    const product = header(request, "x-plex-product");
    const token = header(request, "x-plex-token");
    stand.seen.push({
      client,
      product,
      token,
      what: `${request.method} ${url.pathname}${url.search}`,
    });
    if (client === undefined || product === undefined) {
      json(response, 400, { error: "client and product headers are required" });
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/v2/pins") {
      if (stand.deepStart) {
        const levels = 600;
        response.writeHead(201, { "content-type": "application/json" });
        response.end(`${"[".repeat(levels)}{}${"]".repeat(levels)}`);
        return;
      }
      const id = Number(PIN_ID) + given;
      given += 1;
      setTimeout(() => {
        json(response, 201, { code: CODE, expiresIn: 900, id });
      }, stand.startAfterMs);
      return;
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith("/api/v2/pins/") &&
      misbehaves(stand, request, response)
    ) {
      return;
    }
    const pin = Number(
      /^\/api\/v2\/pins\/(?<id>\d+)$/u.exec(url.pathname)?.groups?.id
    );
    const order = pin - Number(PIN_ID);
    if (request.method === "GET" && order >= 0 && order < given) {
      if (url.searchParams.get("code") !== CODE) {
        json(response, 404, { error: "no such pin" });
        return;
      }
      json(response, 200, {
        authToken:
          stand.confirmed || stand.confirmedOne.has(order) ? TOKEN : null,
        code: CODE,
        id: pin,
      });
      return;
    }
    if (servesItems(stand, request, url, response, token)) {
      return;
    }
    if (servesAccount(stand, request, url, response, token)) {
      return;
    }
    json(response, 404, { error: "not found" });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = readPort(server.address());
  return Object.assign(stand, {
    close: async () => {
      server.close();
      await once(server, "close");
    },
    url: `http://127.0.0.1:${port}`,
  });
};

/** plex.tv's account as a service signed in to by code, at the stand-in, in the suite plex. */
export const describePin = (url: string, id = "plex-tv"): Service => ({
  api: { base_url: url, withhold: ["authToken"] },
  auth: {
    client_header: "X-Plex-Client-Identifier",
    code: "/code",
    expires_in: "/expiresIn",
    id: "/id",
    in: "header",
    // check-public: allow-next-line a placeholder address; the stand-in never serves it
    link: "https://app.example.com/auth#?clientID={client}&code={code}&context%5Bdevice%5D%5Bproduct%5D={product}&forwardUrl={return}",
    name: "X-Plex-Token",
    poll: {
      every_seconds: 1,
      path: "/api/v2/pins/{id}",
      query: { code: "{code}" },
    },
    product: "iii",
    product_header: "X-Plex-Product",
    start: { path: "/api/v2/pins", query: { strong: "true" } },
    token: "/authToken",
    type: "pin",
  },
  id,
  identity: { id: "uuid", name: "username", path: "/api/v2/user" },
  name: id === "plex-tv" ? "Plex" : "Plex Discover",
  suite: { id: "plex", name: "Plex" },
});
