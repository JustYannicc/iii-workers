// approval-gate with its receipt key, standing in: a call whose line may count instead of naming runs
// only when the person was shown all of it, and only a signed answer can say so.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { GateStandIn } from "person-approval/testing";
import { afterAll } from "vitest";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const folder = mkdtempSync(path.join(tmpdir(), "confluence-receipts-"));
const file = path.join(folder, "approval-receipt.pub");
writeFileSync(file, publicKey.export({ format: "pem", type: "spki" }));
process.env.APPROVAL_RECEIPT_KEY_FILE = file;
afterAll(() => {
  Reflect.deleteProperty(process.env, "APPROVAL_RECEIPT_KEY_FILE");
  rmSync(folder, { force: true, recursive: true });
});

/** A gate as new, with its key: clearing one takes the key away too. */
export const cleared = (gate: GateStandIn) => {
  gate.clear();
  gate.signing = { key: privateKey };
  return gate;
};
export const signedGate = () => cleared(new GateStandIn());
