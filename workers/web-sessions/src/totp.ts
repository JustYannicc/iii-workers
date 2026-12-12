// A one-time code from a seed, as an authenticator app makes it (RFC 6238: SHA-1, 30 seconds,
// 6 digits), so an account whose person allowed it signs in without them.
import { createHmac } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const fromBase32 = (seed: string): Buffer => {
  const clean = seed.replaceAll(/[\s=-]/gu, "").toUpperCase();
  let bits = "";
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) {
      throw new Error("the one-time-code seed is not base32");
    }
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
};

/** The code for the 30-second window containing `nowMs`. */
export const totp = (seed: string, nowMs: number): string => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMs / 30_000)));
  const mac = createHmac("sha1", fromBase32(seed)).update(counter).digest();
  // oxlint-disable-next-line no-bitwise -- RFC 6238's dynamic truncation: the low four bits pick the offset
  const offset = (mac.at(-1) ?? 0) & 0x0f;
  // oxlint-disable-next-line no-bitwise -- RFC 6238: the sign bit is masked off the 31-bit code
  const code = (mac.readUInt32BE(offset) & 0x7f_ff_ff_ff) % 1_000_000;
  return code.toString().padStart(6, "0");
};
