import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { setImmediate } from "node:timers/promises";

import { AccessVerificationError } from "access/client";
import { test, vi } from "vitest";

import { StaleOwnerError } from "../src/team/stream-guard.ts";
import { teamDoor } from "../src/team/transport.ts";
import type { Refusal } from "../src/team/transport.ts";
import { listen } from "./relay-fixtures.ts";

const unexpected = (): never => {
  throw new Error("Unexpected route");
};

test.each(["verified", "revoked", "dispatch error"] as const)(
  "HTTP denial waits for a pending periodic check (%s)",
  async (outcome) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const dispatching = Promise.withResolvers<undefined>();
    const denied = Promise.withResolvers<undefined>();
    const renewal = Promise.withResolvers<boolean>();
    const answer = Promise.withResolvers<undefined>();
    let reads = 0;
    const door = teamDoor({
      authorize: async () =>
        await Promise.resolve({
          fresh: () => true,
          waitForConfirmation: async () => await Promise.resolve(true),
          waitForNextConfirmation: async () => await renewal.promise,
          discover: unexpected,
          recheck: async () => {
            reads += 1;
            if (reads === 2) {
              throw new AccessVerificationError("unavailable");
            }
            if (reads === 3) {
              await answer.promise;
              if (outcome === "revoked") {
                throw new AccessVerificationError("denied");
              }
            }
          },
          dispatch: async () => {
            dispatching.resolve(undefined);
            await denied.promise;
            if (outcome === "dispatch error") {
              throw new Error("Unsettled dispatch");
            }
            return { status: 401, code: "unauthorized" } as const;
          },
        }),
      access: unexpected,
      console: unexpected,
      health: unexpected,
      totalMs: 60_000,
    });
    const response = Promise.withResolvers<ServerResponse>();
    door.server.once("request", (_, res) => {
      response.resolve(res);
    });
    try {
      const port = await listen(door.server);
      const pending = fetch(`http://127.0.0.1:${port}/v1/responses`, {
        method: "POST",
        body: JSON.stringify({ model: "version" }),
        headers: {
          authorization: `Bearer ${randomUUID()}`,
          "content-type": "application/json",
        },
      }).catch(() => {});
      const res = await response.promise;
      await dispatching.promise;
      await vi.advanceTimersByTimeAsync(25_000);
      assert.equal(reads, 2);
      denied.resolve(undefined);
      await setImmediate();
      assert.equal(res.headersSent, false);
      renewal.resolve(true);
      await setImmediate();
      assert.equal(reads, 3);
      assert.equal(res.headersSent, false);
      answer.resolve(undefined);
      const result = await pending;
      if (outcome === "revoked") {
        assert.equal(result, undefined);
        assert.equal(res.headersSent, false);
      } else {
        assert.equal(result?.status, outcome === "verified" ? 401 : 503);
        assert.equal(result?.headers.has("retry-after"), false);
      }
      assert.equal(reads, 3);
    } finally {
      renewal.resolve(false);
      answer.resolve(undefined);
      denied.resolve(undefined);
      door.close();
      vi.useRealTimers();
    }
  }
);

test.each<{
  name: string;
  reply: Refusal | undefined;
  status: number;
  retry: string | null;
}>([
  {
    name: "broke off at the provider",
    reply: { status: 502, code: "upstream_failed" },
    status: 502,
    retry: "false",
  },
  { name: "finished", reply: undefined, status: 502, retry: "false" },
  {
    name: "was refused before anything left",
    reply: { status: 429, code: "capacity" },
    status: 503,
    retry: null,
  },
])(
  "an owner gone stale after a turn that $name never invites a second charge",
  async ({ reply, status, retry }) => {
    let settled = false;
    const door = teamDoor({
      authorize: async () =>
        await Promise.resolve({
          fresh: () => !settled,
          waitForConfirmation: async () => await Promise.resolve(false),
          discover: unexpected,
          recheck: async () => {
            if (settled) {
              throw new StaleOwnerError();
            }
            await Promise.resolve();
          },
          dispatch: async () => {
            settled = true;
            return await Promise.resolve(reply);
          },
        }),
      access: unexpected,
      console: unexpected,
      health: unexpected,
      totalMs: 60_000,
    });
    try {
      const port = await listen(door.server);
      const response = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
        method: "POST",
        body: JSON.stringify({ model: "version" }),
        headers: {
          authorization: `Bearer ${randomUUID()}`,
          "content-type": "application/json",
        },
      });
      assert.equal(response.status, status);
      assert.equal(response.headers.get("x-should-retry"), retry);
    } finally {
      door.close();
    }
  }
);
