// Fourteen made-up sign-ins, sealed as the pool's proxy seals them. `node records14.mjs <key file> <out> <json>`,
// where the last holds each account's seconds to live, or both the seconds to live and the seconds since its issue.
import { createCipheriv, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [keyFile, output, wanted] = process.argv.slice(2);
const key = Buffer.from(readFileSync(keyFile, "ascii"), "hex");
const sealed = {};
for (const [slot, life] of Object.entries(JSON.parse(wanted))) {
  const [seconds, age] = [life].flat();
  const [provider, letter] = slot.split("-");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`v1:${provider}:${slot}`));
  const data = JSON.stringify({
    Access: `made-up-access.${slot}.1`,
    Refresh: `made-up-refresh.${slot}.1`,
    Subject:
      provider === "claude"
        ? `00000000-0000-4000-8000-0000000000${letter.charCodeAt(0).toString(16)}`
        : `made-up-${slot}`,
    ...(provider === "claude" && {
      Organization: "00000000-0000-4000-8000-0000000000ff",
    }),
    Expires: new Date(Date.now() + seconds * 1000).toISOString(),
    ...(age && { Issued: new Date(Date.now() - age * 1000).toISOString() }),
  });
  sealed[slot] = Buffer.concat([
    nonce,
    cipher.update(data),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}
writeFileSync(output, JSON.stringify(sealed), { mode: 0o600, flag: "wx" });
