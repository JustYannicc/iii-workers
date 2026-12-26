// Sealed store records and the made-up provider's own list for every slot of slots.json. A slot with
// "empty" has nobody signed in. Never import a real sign-in, and never print a record.
// Usage: node life_records.mjs <vault key> <slots.json> <records out> <grants out>
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [keyFile, slotsFile, output, listFile] = process.argv.slice(2);
const key = Buffer.from(readFileSync(keyFile, "ascii"), "hex");
const digest = (text) => createHash("sha256").update(text).digest("hex");
const records = {};
const grants = {};
for (const slot of JSON.parse(readFileSync(slotsFile, "utf8"))) {
  grants[slot.slot] = { n: 0, refresh: null, used: [], access: {} };
  if (slot.empty) {
    records[`ref-${slot.slot}`] = "empty";
    continue;
  }
  const text = (kind) =>
    `mu-${kind}-${slot.slot}-0-${randomBytes(18).toString("hex")}`;
  const access = text("access");
  const refresh = text("refresh");
  const expires = Date.now() + slot.expires * 1000;
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`v1:${slot.provider}:${slot.slot}`));
  records[`ref-${slot.slot}`] = Buffer.concat([
    nonce,
    cipher.update(
      JSON.stringify({
        Access: access,
        Refresh: refresh,
        Subject: slot.subject,
        ...(slot.organization && { Organization: slot.organization }),
        Expires: new Date(expires).toISOString(),
      })
    ),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
  grants[slot.slot] = {
    n: 0,
    refresh: digest(refresh),
    used: [],
    access: { [digest(access)]: expires },
  };
}
writeFileSync(output, JSON.stringify(records), { mode: 0o600, flag: "wx" });
writeFileSync(listFile, JSON.stringify(grants), { mode: 0o600, flag: "wx" });
