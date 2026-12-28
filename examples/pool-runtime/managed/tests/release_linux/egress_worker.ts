// This synthetic route terminates only loopback usage checks.
import { registerWorker } from "iii-sdk";

import { serveSlack } from "./slack.mjs";
import { serveUsage } from "./usage.mjs";

const route = "proof";
const exit = "exit-a";
const directAddress = "192.0.2.10";
const addressSeen = "192.0.2.9";
const port = 19080;
serveUsage(port);
serveSlack(19_090);
const since = Date.now();
const worker = registerWorker(process.env.III_URL, {
  enableMetricsReporting: false,
  workerName: "tailscale",
});

worker.registerFunction(
  "tailscale::egress::status",
  async (input: { route?: unknown }) => ({
    route: input.route === route ? route : null,
    since,
    exit_node: { name: exit, online: true, in_use: true },
    http_proxy: null,
    listening: { http: null, socks: true },
    proxy: `socks5h://127.0.0.1:${port}`,
    reason: null,
    daemon: true,
    locked: true,
    up: input.route === route,
  }),
  {
    description: "Synthetic local egress status for the managed Linux proof.",
    observable: false,
  }
);

worker.registerFunction(
  "tailscale::egress::verify",
  async (input: { route?: unknown }) => ({
    ok: input.route === route,
    route: input.route === route ? route : null,
    direct_address: directAddress,
    address_seen: addressSeen,
    expected_by: "list",
    exit_node: exit,
    reason: null,
  }),
  {
    description:
      "Synthetic local egress verification for the managed Linux proof.",
    observable: false,
  }
);
