import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";

import { Schema } from "effect";

import type { Run } from "./context.ts";
import { query } from "./pg.ts";
import { POOL } from "./pools.ts";
import { until } from "./processes.ts";

export interface VaultAnswer {
  readonly status: number;
  readonly body: string;
}

export type Observed<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: Error | undefined };

export const observe = async <A>(promise: Promise<A>): Promise<Observed<A>> => {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error : undefined };
  }
};

export const swapCredential = async (
  run: Run,
  socket: string,
  account: string,
  expected: string,
  value: string,
  step?: "claim" | "commit"
) =>
  await vaultRequest(
    run.files.proxyKey,
    socket,
    account,
    expected,
    value,
    step
      ? { "x-pool-operation": "refresh", "x-pool-step": step }
      : { "x-pool-operation": "account.sign_in" }
  );

export const vaultRequest = async (
  key: string,
  socket: string,
  account: string,
  expected: string,
  value: string,
  headers: Record<string, string>
) =>
  await postSocket(
    path.join(path.dirname(socket), "vault.sock"),
    "/vault",
    key,
    headers,
    { account, expected, value }
  );

export const postSocket = async (
  socketPath: string,
  route: string,
  key: string,
  headers: Record<string, string>,
  body: Record<string, string>
): Promise<VaultAnswer> => {
  const reply = Promise.withResolvers<VaultAnswer>();
  const req = request(
    {
      socketPath,
      method: "POST",
      path: route,
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        ...headers,
      },
      timeout: 15_000,
    },
    (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      res.on("end", () => {
        reply.resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf-8"),
        });
      });
      res.on("error", (error) => {
        reply.reject(error);
      });
    }
  );
  req.on("timeout", () => {
    req.destroy(new Error("vault request timed out"));
  });
  req.on("error", (error) => {
    reply.reject(error);
  });
  req.end(JSON.stringify(body));
  return await reply.promise;
};

export const waitForDraining = async (run: Run, account: string) =>
  await until(
    "swap-draining",
    async () => {
      const rows = await query<{ phase: string; outcome: string | null }>(
        run.db,
        `SELECT phase, outcome FROM pool_account_audit
         WHERE pool = $1 AND account = $2 AND operation = 'account.sign_in'
         ORDER BY started_at DESC LIMIT 1`,
        [POOL, account]
      );
      return rows[0]?.phase === "draining" ? rows[0] : undefined;
    },
    10_000,
    25
  );

const putSchema = Schema.Struct({ at: Schema.Finite, name: Schema.String });
export const readPutEvents = (run: Run) => {
  const file = path.join(run.runDir, "vault-puts.jsonl");
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, "utf-8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) =>
      Schema.decodeUnknownSync(Schema.fromJsonString(putSchema))(line)
    );
};

export const waitForVaultPaused = async (run: Run) =>
  await until(
    "vault-paused",
    () => {
      const file = path.join(run.runDir, "vault-paused");
      return existsSync(file)
        ? Schema.decodeUnknownSync(Schema.Int)(
            Number(readFileSync(file, "utf-8"))
          )
        : undefined;
    },
    10_000,
    25
  );

export const requestCompletionAt = (run: Run, mark: string) => {
  const eventSchema = Schema.Struct({
    at: Schema.Finite,
    marker: Schema.optionalKey(Schema.String),
    outcome: Schema.String,
    seq: Schema.Int,
  });
  const events = run
    .transmissions()
    .map((event) => Schema.decodeUnknownSync(eventSchema)(event));
  const first = events.find(
    (event) => event.marker === mark && event.outcome === "first_byte"
  );
  return first === undefined
    ? undefined
    : events.find(
        (event) => event.seq === first.seq && event.outcome === "completed"
      )?.at;
};
