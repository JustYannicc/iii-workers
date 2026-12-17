import { createHmac, createSecretKey, timingSafeEqual } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

import { Option, Schema } from "effect";

export const Change = Schema.Struct({
  operation: Schema.Literals([
    "key.revoke",
    "model.enable",
    "model.disable",
    "account.enroll",
    "account.sign_in",
    "account.retire",
  ]),
  outcome: Schema.Literals(["applied", "failed", "uncertain"]),
});

export const Projection = Schema.Struct({
  action: Schema.Literal("administration"),
  ...Change.fields,
  delivery: Schema.String.check(Schema.isUUID(4)),
  at: Schema.Int.check(Schema.isGreaterThan(0)),
});

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Projection), {
  onExcessProperty: "error",
});
const keyPattern = /^[0-9a-f]{64}$/u;

export const readAdminKey = (file: string | undefined): KeyObject => {
  if (file === undefined || !file.trim()) {
    throw new Error("Missing administrative signing key");
  }
  const info = statSync(file);
  if (!info.isFile() || info.mode % 64 !== 0 || info.size > 66) {
    throw new Error("Invalid administrative key file");
  }
  const value = readFileSync(file, "utf-8").trim();
  if (!keyPattern.test(value)) {
    throw new Error("Invalid administrative key");
  }
  return createSecretKey(Buffer.from(value, "hex"));
};

export const adminMode = (env: NodeJS.ProcessEnv) => {
  if (
    env.EVENTS_MODE === undefined &&
    env.POOL_NAME === undefined &&
    env.EVENTS_ADMIN_KEY_FILE === undefined
  ) {
    return;
  }
  if (
    env.EVENTS_MODE !== "admin-only" ||
    env.EVENTS_DATA_DIR === undefined ||
    !env.EVENTS_DATA_DIR.trim()
  ) {
    throw new Error(
      "Administrative events require an isolated data directory and admin-only mode"
    );
  }
  return readAdminKey(env.EVENTS_ADMIN_KEY_FILE);
};

export const signature = (key: KeyObject, body: string) =>
  createHmac("sha256", key)
    .update("events/admin/v1\0")
    .update(body)
    .digest("hex");

// Authenticate the exact bytes before parsing. Canonical form excludes extra keys,
// repeated JSON fields and alternate encodings of an already recorded delivery.
export const verified = (key: KeyObject, body: string, proof: string) => {
  if (
    body.length > 512 ||
    !keyPattern.test(proof) ||
    !timingSafeEqual(
      Buffer.from(proof, "hex"),
      Buffer.from(signature(key, body), "hex")
    )
  ) {
    return;
  }
  const event = decode(body);
  if (Option.isNone(event) || JSON.stringify(event.value) !== body) {
    return;
  }
  return event.value;
};
