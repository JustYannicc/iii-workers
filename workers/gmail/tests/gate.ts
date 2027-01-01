// approval-gate with receipts, standing in: only a person's allow of a call lets it run.
import { generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";
import { onTestFinished } from "vitest";

import { createScheduled, sendDraft, sendMessage } from "../src/contracts.ts";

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
    // Even a short mail to one person needs the whole call shown.
    if (
      contract.id === sendDraft.id ||
      contract.id === sendMessage.id ||
      contract.id === createScheduled.id
    ) {
      gate.allowShownWhole(contract, input, SESSION);
    } else {
      gate.allow(contract, input, SESSION);
    }
    return call(contract, input, fromSession);
  });
