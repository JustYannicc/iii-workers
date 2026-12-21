import { createPrivateKey, randomBytes, sign } from "node:crypto";

import { Schema } from "effect";
import {
  capture,
  compareRestore,
  readBundle,
  readPolicy,
} from "pool-restore/managed";
import type { Bundle } from "pool-restore/managed";

import { snapshot } from "./database.ts";
import { bytes, input, json, publish } from "./files.ts";

const readFence = Schema.decodeUnknownSync(
  Schema.Struct({
    database: Schema.NonEmptyString,
    fencedAtMs: Schema.Int.check(Schema.isGreaterThan(0)),
    isolated: Schema.Literal(true),
    operation: Schema.Literals(["capture", "check", "check-telemetry"]),
  }),
  { onExcessProperty: "error" }
);

const issue = (
  issuer: "access" | "telemetry" | "manifest",
  message: string
) => {
  const key = createPrivateKey({
    key: bytes(issuer.toUpperCase()),
    type: "pkcs8",
    format: "der",
  });
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("Wrong signing key");
  }
  return sign(null, Buffer.from(message), key).toString("hex");
};

const pinPattern = /^[a-f0-9]{64}$/u;
const run = async (command: string) => {
  const policy = json("POLICY", readPolicy);
  const fence = json("FENCE", readFence);
  const { database, fencedAtMs } = fence;
  const now = Date.now();
  if (
    command !== fence.operation ||
    now < fencedAtMs ||
    now - fencedAtMs > policy.maxAgeMs
  ) {
    return "invalid_fence_or_clock";
  }
  const full = command !== "check-telemetry";
  let evidence: Bundle;
  let pin: string;
  if (command === "capture") {
    const data = await snapshot(database, policy, true, fencedAtMs);
    if ("hold" in data) {
      return data.hold;
    }
    if (!data.managed) {
      return "missing_inventory";
    }
    pin = randomBytes(32).toString("hex");
    try {
      evidence = capture(
        policy,
        { cutoffId: pin, fencedAtMs, capturedAtMs: data.databaseTimeMs },
        { ...data, managed: data.managed },
        issue
      );
    } catch {
      return "invalid_source_or_signer";
    }
    const problem = compareRestore(
      policy,
      pin,
      evidence,
      data,
      "capture",
      Date.now()
    );
    if (problem !== undefined) {
      return problem;
    }
    try {
      publish("EVIDENCE", JSON.stringify(evidence));
      publish("TRANSFER", pin);
    } catch {
      return "cannot_save_evidence";
    }
    console.log("captured");
    return;
  }
  try {
    pin = input("PIN");
    evidence = json("EVIDENCE", readBundle);
    if (
      !pinPattern.test(pin) ||
      evidence.point.cutoffId !== pin ||
      evidence.point.fencedAtMs !== fencedAtMs
    ) {
      return "untrusted_cutoff";
    }
  } catch {
    return "untrusted_cutoff";
  }
  const data = await snapshot(database, policy, full, fencedAtMs);
  if ("hold" in data) {
    return data.hold;
  }
  const problem = compareRestore(
    policy,
    pin,
    evidence,
    data,
    full ? "managed" : "telemetry",
    Date.now()
  );
  if (problem === undefined) {
    console.log(
      full ? "managed evidence_matches" : "telemetry evidence_matches"
    );
  }
  return problem;
};

const [command] = process.argv.slice(2);
if (
  command === undefined ||
  process.argv.length !== 3 ||
  !["capture", "check", "check-telemetry"].includes(command)
) {
  console.error("Choose capture, check or check-telemetry.");
  process.exitCode = 2;
} else {
  const problem = await run(command).catch(() => "invalid_private_input");
  if (problem !== undefined) {
    console.error(`hold ${problem}`);
    process.exitCode = 1;
  }
}
