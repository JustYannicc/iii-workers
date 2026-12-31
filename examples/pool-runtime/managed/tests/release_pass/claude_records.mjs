// Fresh test-only vault records for two Claude subscriptions and one ChatGPT
// account. Never import a real grant or print a record.
import { createCipheriv, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [keyFile, output] = process.argv.slice(2);
const { lifetime } = JSON.parse(
  readFileSync(new URL("chosen.json", import.meta.url), "utf8")
);
const key = Buffer.from(readFileSync(keyFile, "ascii"), "hex");
const uuid = (kind, slot) => `00000000-0000-4000-8000-0000000${kind}${slot}`;
const claude = (slot) => ({
  Access: `fixture-${slot}`,
  Refresh: `fixture-${slot}`,
  Subject: uuid("000", slot),
  Organization: uuid("001", slot),
  Issued: new Date().toISOString(),
  Expires: new Date(Date.now() + lifetime * 1000).toISOString(),
});
const chat = (slot) => ({
  Access: "fixture",
  Refresh: "fixture",
  Subject: slot,
  Expires: new Date(Date.now() + 86_400_000).toISOString(),
});
const records = {};
for (const [slot, provider, grant] of [
  ["a1", "claude", claude],
  ["a2", "claude", claude],
  ["c1", "codex", chat],
]) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`v1:${provider}:${slot}`));
  records[`ref-${slot}`] = Buffer.concat([
    nonce,
    cipher.update(JSON.stringify(grant(slot))),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}
writeFileSync(output, JSON.stringify(records), { mode: 0o600, flag: "wx" });
