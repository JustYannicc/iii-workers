import { createHash } from "node:crypto";

import { readInput } from "./blob.ts";

// These digests bind the source metadata and file-to-blob assignments together.
// Change them only after comparing the manifest with the upstream commit.
const digests = {
  logos: "b0d87f24fe1fb8930c7dd537b64ddbf52a53682154158f5105ec3ad763caaeab",
  svgl: "a948a385b930bb2fe6a23a6d7ed399981c112dff38f4e6078e3b7ec8cd9d7cb8",
};

export const verifyPin = (name: keyof typeof digests, bytes: Uint8Array) => {
  if (createHash("sha256").update(bytes).digest("hex") !== digests[name]) {
    throw new Error(`${name}-pin.json differs from its recorded digest`);
  }
};

// Bound each file before loading it as typed JSON. Check the values too,
// in case the imported module was cached or the file changed between reads.
for (const name of ["logos", "svgl"] as const) {
  verifyPin(
    name,
    readInput(new URL(`../vendor/${name}-pin.json`, import.meta.url))
  );
}

export const { default: logos } = await import("../vendor/logos-pin.json", {
  with: { type: "json" },
});
export const { default: svgl } = await import("../vendor/svgl-pin.json", {
  with: { type: "json" },
});

export const encoded = (pin: typeof svgl | typeof logos) =>
  Buffer.from(`${JSON.stringify(pin, null, 2)}\n`);

verifyPin("logos", encoded(logos));
verifyPin("svgl", encoded(svgl));
