// The secrets worker as the writer asks it, with the same record for every account, readable by
// the pool. Records are found by the name every release so far has written them under.
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { CallFailed } from "iii-effect";

import type { Release } from "./release.ts";

export const vaultBackend = "store";
const Request = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(Schema.String),
  expected: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.String),
});
const asked = Schema.decodeUnknownSync(Request);
const failed = (functionId: string, code: string) =>
  Effect.fail(new CallFailed({ functionId, code, message: "synthetic" }));

/** `refuses` and `hangs`: no write is taken, though reads still are, unlike at a real store's
 * limit. `loses`: the next write is taken, and its answer is lost. `hides`: the next write is taken
 * and confirmed, and the value cannot be read after it. */
type Trouble = "refuses" | "hangs" | "loses" | "hides" | undefined;

export const secretStore = (first: string) => {
  let record = first;
  let trouble: Trouble;
  let ended = false;
  let writes = 0;
  let hidden = false;
  let looks = 0;
  const write = (
    functionId: string,
    { expected, value }: typeof Request.Type
  ) => {
    writes += 1;
    if (trouble === "refuses" || trouble === "hangs") {
      return failed(
        functionId,
        trouble === "refuses" ? "BACKEND_ERROR" : "SECRET_BACKEND_UNAVAILABLE"
      );
    }
    const swapped = value !== undefined && expected === record;
    if (swapped) {
      record = value;
      if (trouble === "loses") {
        trouble = undefined;
        return failed(functionId, "TIMEOUT");
      }
      hidden = trouble === "hides";
    }
    return Effect.succeed({ swapped });
  };
  const answer = (functionId: string, request: typeof Request.Type) => {
    const name = request.name ?? request.ref?.replace("secret://", "") ?? "";
    const answers = new Map<string, Schema.Json>([
      ["secrets::status", { key: { ok: true } }],
      [
        `${vaultBackend}::status`,
        { reason: trouble === "refuses" ? "rate_limited" : "ok" },
      ],
    ]);
    if (/^pool\.[a-z-]+$/u.test(name)) {
      answers.set("secrets::resolve", { name, value: record });
      answers.set("secrets::get", {
        name,
        ref: `secret://${name}`,
        store: "vault",
        backend: vaultBackend,
        consumers: ["pools"],
        fingerprint: createHash("sha256").update(record).digest("hex"),
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      if (functionId === "secrets::compare-and-set") {
        return write(functionId, request);
      }
      if (functionId === "secrets::resolve" && hidden) {
        looks += 1;
        return failed(functionId, "SECRET_BACKEND_UNAVAILABLE");
      }
    }
    const found = answers.get(functionId);
    return found === undefined
      ? failed(functionId, "missing")
      : Effect.succeed(found);
  };
  return {
    record: () => record,
    writes: () => writes,
    /** How often it was asked in vain for the write it hides. */
    looks: () => looks,
    trouble: (now: Trouble) => {
      trouble = now;
    },
    /** The writer's process is gone: whatever still waits in it hears nothing more. */
    end: () => {
      ended = true;
    },
    layer: (release: Release) =>
      release.iii.testLayer({
        name: "pools",
        intercept: ({ functionId, payload }) =>
          Effect.suspend(() =>
            ended ? Effect.never : answer(functionId, asked(payload))
          ),
      }),
  };
};

export const secrets = (release: Release, record: string) =>
  secretStore(record).layer(release);
