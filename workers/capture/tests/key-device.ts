// A device with a key of its own, for the key tests: it signs as a phone's keystore would.
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { onTestFinished } from "vitest";

import { openKeyList } from "../src/key-list.ts";
import type { Proof } from "../src/key-proof.ts";

export const ADDRESS = "https://capture.example.com:8443";

export const makeDevice = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  // The point is the last 65 bytes of the public key's DER.
  const key = publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-65)
    .toString("base64url");
  return {
    key,
    signs: (
      purpose: string,
      random: string,
      time = Date.now(),
      address = ADDRESS
    ): Proof => ({
      key,
      random,
      signature: sign(
        "sha256",
        Buffer.from(
          [
            "iii device sign-in 1",
            purpose,
            address,
            "none",
            key,
            random,
            String(time),
          ].join("\n")
        ),
        { dsaEncoding: "ieee-p1363", key: privateKey }
      ).toString("base64url"),
      time_ms: time,
    }),
  };
};

/** A path for a key list in a folder of this test's own. */
export const keyFile = () => {
  const folder = mkdtempSync(path.join(tmpdir(), "capture-keys-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  return path.join(folder, "keys.sqlite");
};

export const keyList = (file = keyFile()) => {
  const list = openKeyList(file);
  onTestFinished(list.close);
  return list;
};
