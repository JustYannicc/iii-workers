import { once } from "node:events";
import { createServer, request } from "node:http";
import { text } from "node:stream/consumers";

import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { fallbackProof } from "../src/routing/claude-fallback.ts";
import type { TeamConfig } from "../src/team/config.ts";
import { opus, route, sonnet } from "./claude-routes.ts";
import { responseOf } from "./relay-fixtures.ts";
import { accessKey } from "./team-managed-owner.ts";

export const header = "x-pool-claude-fallback";
export const send = (socketPath: string, model: string, marker: string) =>
  Effect.promise(async (signal) => {
    const req = request({
      socketPath,
      method: "POST",
      path: "/v1/messages",
      signal,
      headers: {
        authorization: `Bearer ${accessKey()}`,
        "content-type": "application/json",
        [header]: [marker, marker],
      },
    });
    const response = responseOf(req);
    req.end(
      JSON.stringify({
        model,
        prompt_cache_key: "session",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 16,
      })
    );
    const res = await response;
    return {
      status: res.statusCode,
      headers: res.rawHeaders,
      body: await text(res),
    };
  });

const reading = (
  model: string,
  account: string,
  exhausted: boolean,
  observedAt: number,
  fableEmpty = false
) => {
  const r = route(model, account, exhausted && !fableEmpty ? [2] : []);
  const [, week] = r.windows;
  const windows =
    fableEmpty && week
      ? [
          ...r.windows,
          { ...week, bucket: `${account}-seven_day_fable`, remaining: 0 },
        ]
      : r.windows;
  return {
    ...r,
    aliases: model === sonnet ? r.aliases : [],
    observedAt,
    windows: windows.map((w) => ({
      ...w,
      observedAt,
      resetAt: observedAt + 3_600_000,
    })),
  };
};

interface Refusal {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
}
const throttled: Refusal = { status: 429, headers: { "retry-after": "60" } };

export const proxy = (
  config: TeamConfig,
  beforeInventory?: (reply: () => void) => void,
  retryFrom?: "ordinary" | "fallback" | "fable_empty" | "weekly_only",
  refusal: Refusal = throttled
) =>
  Effect.gen(function* listen() {
    const sql = yield* SqlClient.SqlClient;
    const calls: {
      account: string | undefined;
      matches: boolean;
      buckets: unknown[];
    }[] = [];
    const proofs: string[] = [];
    const observedAt = Date.now() - 100;
    const fableEmpty = retryFrom === "fable_empty";
    const models = fableEmpty
      ? [opus, sonnet, "claude-fable-5-2"]
      : [opus, sonnet];
    const exhausted = (account: string) => {
      if (!retryFrom) {
        return account === "one";
      }
      if (account === "one") {
        return retryFrom === "fallback";
      }
      // Ordinary capacity on two returns after the first dispatch.
      return calls.length === 0;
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
          res.end(
            JSON.stringify(
              config.accounts.flatMap((account) =>
                models.map((model) => {
                  const row = reading(
                    model,
                    account,
                    exhausted(account),
                    observedAt,
                    fableEmpty
                  );
                  if (retryFrom !== "weekly_only") {
                    return row;
                  }
                  return {
                    ...row,
                    noSession: true,
                    windows: row.windows.filter((w) =>
                      w.bucket.endsWith("-seven_day")
                    ),
                  };
                })
              )
            )
          );
        };
        if (beforeInventory) {
          beforeInventory(reply);
        } else {
          reply();
        }
        return;
      }
      const account = req.headers["x-pool-account"];
      const proof = req.headers[header];
      if (Schema.is(Schema.String)(proof)) {
        proofs.push(proof);
      }
      const model = req.headers["x-pool-model"];
      let expected: string | undefined;
      if (
        fableEmpty &&
        Schema.is(Schema.String)(model) &&
        Schema.is(Schema.String)(account)
      ) {
        expected = Redacted.value(
          fallbackProof(reading(model, account, true, observedAt, true))
        );
      } else if (account === "one" && exhausted(account)) {
        expected = Redacted.value(
          fallbackProof(reading(sonnet, "one", true, observedAt))
        );
      }
      Effect.runPromise(sql`SELECT e->>'bucket' AS bucket FROM gateway_route_state,
       jsonb_array_elements(body::jsonb->'active') h,
       jsonb_array_elements(h->'estimates') e ORDER BY bucket`)
        .then((rows) => {
          calls.push({
            account: Schema.is(Schema.String)(account) ? account : undefined,
            matches: proof === expected && (fableEmpty || model === sonnet),
            buckets: rows.map((row) => row.bucket),
          });
          if (!fableEmpty && account === (retryFrom ? "one" : "two")) {
            res.writeHead(refusal.status, refusal.headers);
            res.end();
            return res;
          }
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
    return { calls, proofs };
  });
