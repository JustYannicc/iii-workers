// Fresh test-only vault records. Never import a real grant or print a record.
import { createCipheriv, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [keyFile, output] = process.argv.slice(2);
const key = Buffer.from(readFileSync(keyFile, "ascii"), "hex");
const records = {};
for (const slot of ["a1", "a2"]) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`v1:codex:${slot}`));
  const data = JSON.stringify({
    Access: "fixture",
    Refresh: "fixture",
    Subject: slot,
    Expires: new Date(Date.now() + 86400000).toISOString(),
  });
  records[`ref-${slot}`] = Buffer.concat([
    nonce,
    cipher.update(data),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}
writeFileSync(output, JSON.stringify(records), { mode: 0o600, flag: "wx" });
