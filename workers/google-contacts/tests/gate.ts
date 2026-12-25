// approval-gate with receipts, standing in: only a person's allow of a call lets it run.
import { generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";
import { onTestFinished } from "vitest";

import { deletePeople } from "../src/contracts.ts";
import { functions } from "./support.ts";

export const gate = new GateStandIn();
export const gated = serve(gate.consume);
export const SESSION = "s_1";
/** The call as the agent harness makes it for a session, once the gate released it. */
export const fromSession = { metadata: { __harness_session: SESSION } };
export const FROM_HARNESS = { caller: { worker: "harness" } };

let key: KeyObject | undefined;
/** The gate signs its answers, and for the rest of the test the worker has the key to check them. */
export const signingGate = () => {
  if (key === undefined) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const folder = mkdtempSync(path.join(tmpdir(), "receipt-key-"));
    const file = path.join(folder, "approval-receipt.pub");
    writeFileSync(file, publicKey.export({ format: "pem", type: "spki" }));
    process.env.APPROVAL_RECEIPT_KEY_FILE = file;
    key = privateKey;
    onTestFinished(() => {
      Reflect.deleteProperty(process.env, "APPROVAL_RECEIPT_KEY_FILE");
      key = undefined;
      rmSync(folder, { force: true, recursive: true });
    });
  }
  gate.signing = { key };
};

/** The call, allowed by the person exactly as it is, where they were shown as much as it needs. */
export const once = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) =>
  Effect.suspend(() => {
    gate.clear();
    signingGate();
    // Its line may only count the contacts.
    if (contract.id === deletePeople.id) {
      gate.allowShownWhole(contract, input, SESSION);
    } else {
      gate.allow(contract, input, SESSION);
    }
    return call(contract, input, fromSession);
  });

/** The worker with the gate, called by the agent harness, as a call the person allowed is. */
export const asking = (
  answer: Parameters<typeof withConnect>[1],
  accounts: Parameters<typeof functions>[0] = []
) =>
  withConnect(Layer.mergeAll(functions(accounts), gated), answer, {
    ...FROM_HARNESS,
  });
