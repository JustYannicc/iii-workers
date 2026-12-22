import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { Effect, Schema } from "effect";
import type { WebSocket } from "ws";

import { fieldRefusals } from "../src/team/request-fields.ts";
import { teamDoor } from "../src/team/transport.ts";
import type { DoorOptions, Refusal } from "../src/team/transport.ts";

// Frames can arrive in one tick, so read them from a queue, never with once().
export const inbox = (ws: WebSocket) => {
  const queued: string[] = [];
  const waiting: ((frame: string) => void)[] = [];
  ws.on("message", (data, binary) => {
    assert.equal(binary, false);
    assert.ok(Buffer.isBuffer(data));
    const frame = data.toString("utf-8");
    const next = waiting.shift();
    if (next) {
      next(frame);
      return;
    }
    queued.push(frame);
  });
  return {
    pending: () => queued.length,
    next: async () => {
      const frame = queued.shift();
      if (frame !== undefined) {
        return frame;
      }
      const { promise, resolve } = Promise.withResolvers<string>();
      waiting.push(resolve);
      return await promise;
    },
  };
};
export interface Settling {
  readonly published: PromiseWithResolvers<undefined>;
  readonly settled: PromiseWithResolvers<undefined>;
  // The upstream's ending; null sends none.
  readonly ending?: string | null;
  // An event the upstream sends after its ending.
  readonly after?: string;
  readonly refusal?: Refusal | undefined;
  // Dispatch rejects instead of settling.
  readonly rejects?: boolean;
}
export const listen = async (expireAfterAuth = false, settling?: Settling) => {
  const key = randomUUID();
  const refusals = fieldRefusals();
  const seen: string[] = [];
  const turns: {
    path: string;
    bytes: number;
    affinity: string | undefined;
    body: Uint8Array;
  }[] = [];
  const routed: string[] = [];
  let valid = true;
  const route: DoorOptions["access"] = async (req, res) => {
    routed.push(req.url ?? "");
    res.end();
    await once(res, "finish");
  };
  const recheck = async () => {
    await Effect.runPromise(
      valid ? Effect.void : Effect.fail({ _tag: "Revoked" })
    );
  };
  const door = teamDoor({
    onFieldRefusal: refusals.record,
    access: route,
    authorize: async (received) => {
      assert.equal(received, key);
      await recheck();
      valid = !expireAfterAuth;
      return {
        discover: async () => {
          await recheck();
          return [{ provider: "lab", model: "canonical" }];
        },
        dispatch: async (request, out): Promise<Refusal | undefined> => {
          // Only the canonical operation and parsed body reach dispatch.
          assert.equal("headers" in request, false);
          assert.equal("url" in request, false);
          const { path, bytes, affinity } = request;
          const body = request.body("canonical");
          turns.push({ path, bytes, affinity, body });
          seen.push(Buffer.from(body).toString());
          if (request.model === "restricted") {
            return { code: "forbidden", status: 403 };
          }
          if (request.model === "limited") {
            return { code: "rate_limited", status: 429 };
          }
          if (request.model === "disabled") {
            return { code: "model_unavailable", status: 404 };
          }
          if (out.sendEvent) {
            out.sendEvent(JSON.stringify({ type: "response.created" }));
            if (settling?.ending !== null) {
              out.sendEvent(
                settling?.ending ??
                  JSON.stringify({ type: "response.completed" })
              );
            }
            if (settling?.after !== undefined) {
              out.sendEvent(settling.after);
            }
            settling?.published.resolve(undefined);
            await settling?.settled.promise;
            if (settling?.rejects === true) {
              throw new Error("unsettled");
            }
            return settling?.refusal;
          }
          await out.write(Buffer.from("data: ok\n\n"), true);

          return undefined;
        },
        recheck,
      };
    },
    console: route,
    health: async () => {
      await recheck();
      return true;
    },
    totalMs: 60_000,
  });
  door.server.listen(0, "127.0.0.1");
  await once(door.server, "listening");
  const address = door.server.address();
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(address);
  const host = `127.0.0.1:${port}`;
  return {
    ...door,
    refusals,
    key,
    routed,
    seen,
    turns,
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    http: `http://${host}`,
    revoke: () => {
      valid = false;
    },
    ws: `ws://${host}/v1/responses`,
  };
};
