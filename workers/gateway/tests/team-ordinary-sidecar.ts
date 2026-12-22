import { once } from "node:events";
import { createServer } from "node:http";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { TeamConfig } from "../src/team/config.ts";
import { route, sonnet } from "./claude-routes.ts";
import { configFor } from "./team-vault-fixture.ts";

export const ordinaryConfig = (
  dir: string,
  accounts: readonly string[]
): TeamConfig => ({
  ...configFor(dir),
  ttlMs: 30_000,
  renewMs: 5000,
  pauseMs: 10_000,
  accounts: [...accounts],
  slots: accounts.map((account) => ({
    account,
    provider: "claude",
    service: false,
    inactive: false,
  })),
});

// What admission stored for a request in flight: its hold, its session pin
// and its turn. A second admission would change one of them.
interface Stored {
  readonly active: readonly {
    readonly id: string;
    readonly account: string;
    readonly attempt: number;
    readonly estimates: readonly unknown[];
  }[];
  readonly pins: readonly {
    readonly account: string;
    readonly pending?: string;
  }[];
  readonly turns: number;
}

interface Controls {
  readonly checking?: () => boolean;
  readonly beforeInventory?: (reply: () => void) => void;
  /** Headers of a 503 from this account, instead of an answer. */
  readonly refusal?: (account: string) => Record<string, string> | undefined;
  /** Whether this account's next inventory row has no usable reading. */
  readonly unreadable?: (account: string) => boolean;
  /** Whether this account's next inventory row has no five-hour quota left. */
  readonly exhausted?: (account: string) => boolean;
}

// A sidecar stand-in with one healthy Claude subscription per account. Every
// request other than the private reads counts as an inference. While
// `checking`, account two has the larger balance, so a ranking that ignored
// the session pin would leave account one, and the state stored for the
// request in flight is read at each inventory read and at the inference.
export const sidecar = (
  config: TeamConfig,
  { checking, beforeInventory, refusal, unreadable, exhausted }: Controls
) =>
  Effect.gen(function* listen() {
    const sql = yield* SqlClient.SqlClient;
    const calls: string[] = [];
    const seen: Stored[] = [];
    const probed = Promise.withResolvers<undefined>();
    const record = async () => {
      const rows = await Effect.runPromise(sql<Stored>`SELECT
        body::jsonb->'active' AS active, body::jsonb->'pins' AS pins,
        (SELECT count(*)::int FROM gateway_outbox) AS turns
        FROM gateway_route_state`);
      seen.push(...rows.filter((row) => row.active.length > 0));
    };
    const observedAt = Date.now() - 100;
    const reading = (account: string) => {
      const larger = checking?.() === true && account === "two";
      const zeros = exhausted?.(account) === true ? [0] : [];
      const row = route(sonnet, account, zeros, larger ? 10_000 : 9000);
      if (unreadable?.(account) === true) {
        return { ...row, healthy: false, observedAt: 0, windows: [] };
      }
      return {
        ...row,
        observedAt,
        windows: row.windows.map((w) => ({
          ...w,
          observedAt,
          resetAt: observedAt + 3_600_000,
        })),
      };
    };
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === "/vault-ready") {
        res.end(JSON.stringify(config.slots));
        return;
      }
      if (req.url === "/accounting") {
        res.end("[]");
        return;
      }
      if (req.url === "/inventory") {
        const reply = () => {
          res.end(JSON.stringify(config.accounts.map(reading)));
        };
        if (checking?.() !== true) {
          res.once("finish", () => {
            probed.resolve(undefined);
          });
          reply();
          return;
        }
        record()
          .then(() => {
            (
              beforeInventory ??
              ((send) => {
                send();
              })
            )(reply);
            return res;
          })
          .catch(() => res.destroy());
        return;
      }
      const account = String(req.headers["x-pool-account"]);
      calls.push(account);
      const refused = refusal?.(account);
      if (refused) {
        res.writeHead(503, refused).end();
        return;
      }
      record()
        .then(() => {
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(
            '{"content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":2,"output_tokens":1}}'
          );
        })
        .catch(() => res.destroy());
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      })
    );
    server.listen(config.proxySocket);
    yield* Effect.promise(async () => {
      await once(server, "listening");
    });
    return { calls, seen, probed: probed.promise };
  });
