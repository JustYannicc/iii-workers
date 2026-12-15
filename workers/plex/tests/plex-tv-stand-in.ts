// A stand-in for plex.tv on loopback, for a proof on a scratch engine: the worker started with
// PLEX_TV_STAND_IN set to its address signs in by code here, and lists the servers here. It
// answers a code (POST /api/v2/pins), whether it was confirmed (GET /api/v2/pins/{id}), who signed
// in, the servers the account reaches, whether watch state syncs and the account's watch history
// (POST /api, as community.plex.tv). POST /confirm stands for the
// person allowing the code at plex.tv. Run it: node tests/plex-tv-stand-in.ts [port]
import { once } from "node:events";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";

const CODE = "STANDIN0CODE";
const PIN = "777";
const TOKEN = "stand-in-account-token-0123456789";
const HASH = "0123456789abcdef0123456789abcdef";

/** The servers the account reaches: its own, and one shared with it. */
const SERVERS = [
  {
    accessToken: TOKEN,
    clientIdentifier: "home-server-0001",
    connections: [
      {
        local: false,
        relay: false,
        uri: `https://93-184-216-34.${HASH}.plex.direct:32400`,
      },
    ],
    name: "Home",
    owned: true,
    provides: "server",
  },
  {
    accessToken: "stand-in-shared-server-token-0123",
    clientIdentifier: "rented-server-0002",
    connections: [
      {
        local: false,
        relay: false,
        uri: `https://93-184-216-35.${"f".repeat(32)}.plex.direct:32400`,
      },
    ],
    name: "Rented",
    owned: false,
    provides: "server",
  },
];

/** community.plex.tv's answer to GetWatchHistoryHub: one film the account watched. */
const HISTORY = {
  data: {
    user: {
      watchHistory: {
        nodes: [
          {
            date: new Date().toISOString(),
            id: "stand-in-activity-1",
            metadataItem: {
              grandparent: null,
              id: "5d776be17a53e9001e732ab9",
              index: null,
              parent: null,
              title: "A Film Watched Elsewhere",
              type: "MOVIE",
              year: 1999,
            },
          },
        ],
        pageInfo: { endCursor: null, hasNextPage: false },
      },
    },
  },
};

/** What the stand-in answers: JSON as plex.tv sends it. */
type Body =
  | typeof HISTORY
  | Readonly<Record<string, string | number | boolean | null>>
  | readonly (typeof SERVERS)[number][];

const answer = (response: ServerResponse, status: number, body: Body) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

export const startPlexTvStandIn = async (port: number) => {
  let confirmed = false;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const route = `${request.method} ${url.pathname}`;
    const token = request.headers["x-plex-token"];
    process.stdout.write(
      `${route}${token === undefined ? "" : " (with a token)"}\n`
    );
    if (route === "POST /api/v2/pins") {
      answer(response, 201, { code: CODE, expiresIn: 900, id: Number(PIN) });
    } else if (route === `GET /api/v2/pins/${PIN}`) {
      answer(response, 200, {
        authToken: confirmed ? TOKEN : null,
        code: CODE,
        id: Number(PIN),
      });
    } else if (route === "POST /confirm") {
      confirmed = true;
      answer(response, 200, { confirmed });
    } else if (token !== TOKEN) {
      answer(response, 401, { error: "unauthorized" });
    } else if (route === "GET /api/v2/user") {
      answer(response, 200, {
        authToken: TOKEN,
        username: "someone",
        uuid: "stand-in-person",
      });
    } else if (route === "GET /api/v2/resources") {
      answer(response, 200, SERVERS);
    } else if (route === "GET /api/v2/user/view_state_sync") {
      answer(response, 200, { consent: true });
    } else if (route === "POST /api") {
      answer(response, 200, HISTORY);
    } else {
      answer(response, 404, { error: "not found" });
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return server;
};

if (import.meta.main) {
  const port = Number(process.argv[2] ?? "47321");
  await startPlexTvStandIn(port);
  process.stdout.write(`plex.tv stand-in on http://127.0.0.1:${port}\n`);
}
