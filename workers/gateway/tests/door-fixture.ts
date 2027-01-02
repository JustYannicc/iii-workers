// What the front door's tests share: a free port, and the door in front of a stand-in proxy.
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";

import { Layer, Schema } from "effect";
import { testLayer } from "iii-effect";

import { balanceDefaults } from "../src/balance-settings.ts";
import type { KeyCap } from "../src/cap-settings.ts";
import { capacityDefaults } from "../src/capacity-settings.ts";
import {
  AllowedDestinations,
  decodeDestinations,
} from "../src/destinations.ts";
import { settings } from "../src/settings.ts";
import { historyDefaults } from "../src/usage/history-settings.ts";

const Bound = Schema.Struct({ port: Schema.Int });

export const listenOn = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return Schema.decodeUnknownSync(Bound)(server.address()).port;
};

/** A port free a moment ago, for the front door's listen setting. */
export const freePort = async () => {
  const probe = createServer();
  const port = await listenOn(probe);
  probe.close();
  await once(probe, "close");
  return port;
};

export const originAt = (port: number) => `http://127.0.0.1:${port}`;

/** What a front door layer needs to listen on `port` and relay to a stand-in on `proxyPort`. */
export const doorBeside = (
  port: number | undefined,
  proxyPort: number,
  caps: readonly KeyCap[] = [],
  worker = testLayer(),
  dictationCleanup = false,
  notForChat?: readonly string[],
  historyUrl?: string,
  readAloud = false
) =>
  Layer.mergeAll(
    Layer.succeed(AllowedDestinations)(
      decodeDestinations(
        JSON.stringify({
          main: { trafficOrigin: originAt(proxyPort) },
        })
      )
    ),
    settings.of({
      ...historyDefaults,
      ...capacityDefaults,
      caps,
      balance: balanceDefaults,
      connectSeconds: 5,
      dictationCleanup,
      instances: [
        {
          ...(historyUrl !== undefined && { history: { url: historyUrl } }),
          labels: {},
          managementKey: "secret://UNUSED",
          name: "main",
          trafficUrl: originAt(proxyPort),
          url: "https://management.example.com",
        },
      ],
      ...(notForChat && { notForChat }),
      readAloud,
      listen: port === undefined ? "" : `127.0.0.1:${port}`,
      requestSeconds: 5,
      streamIdleSeconds: 60,
      streamTotalMinutes: 25,
      timeZone: "UTC",
    }),
    worker
  );
