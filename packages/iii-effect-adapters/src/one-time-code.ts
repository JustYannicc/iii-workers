// A one-time code from a seed, as an authenticator app makes it (RFC 6238), so an account whose
// person allowed it signs in without them. A seed is base32 (SHA-1, 30 seconds, 6 digits), or the
// otpauth://totp/ address a site's QR code holds, which may name another period, length or hash.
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
  if (bytes.length === 0) {
    throw new Error("the one-time-code seed is empty");
  }
  return Buffer.from(bytes);
};

const HASHES = new Map([
  ["SHA1", "sha1"],
  ["SHA256", "sha256"],
  ["SHA512", "sha512"],
]);

interface Recipe {
  readonly digits: number;
  readonly hash: string;
  readonly periodMs: number;
  readonly seed: string;
}

const whole = (given: string | null, usual: number, most: number) => {
  const number = given === null ? usual : Number(given);
  if (!Number.isInteger(number) || number < 1 || number > most) {
    throw new Error("the one-time-code address asks for a code nobody makes");
  }
  return number;
};

const recipeOf = (seed: string): Recipe => {
  if (!/^otpauth:/iu.test(seed.trim())) {
    return { digits: 6, hash: "sha1", periodMs: 30_000, seed };
  }
  const address = URL.parse(seed.trim());
  // Codes counted by use (otpauth://hotp/) would need the count kept, and written back.
  if (address?.host.toLowerCase() !== "totp") {
    throw new Error("the one-time-code address is not a time-based one");
  }
  const asked = address.searchParams;
  const hash = HASHES.get(
    (asked.get("algorithm") ?? "SHA1").toUpperCase().replace("-", "")
  );
  if (hash === undefined) {
    throw new Error("the one-time-code address names an unknown hash");
  }
  return {
    digits: whole(asked.get("digits"), 6, 10),
    hash,
    periodMs: whole(asked.get("period"), 30, 3600) * 1000,
    seed: asked.get("secret") ?? "",
  };
};

/** The code for the window containing `nowMs`. Throws, never quoting the seed, when it is none. */
export const totp = (seed: string, nowMs: number): string => {
  const { digits, hash, periodMs, seed: key } = recipeOf(seed);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMs / periodMs)));
  const mac = createHmac(hash, fromBase32(key)).update(counter).digest();
  // oxlint-disable-next-line no-bitwise -- RFC 6238's dynamic truncation: the low four bits pick the offset
  const offset = (mac.at(-1) ?? 0) & 0x0f;
  // oxlint-disable-next-line no-bitwise -- RFC 6238: the sign bit is masked off the 31-bit code
  const code = (mac.readUInt32BE(offset) & 0x7f_ff_ff_ff) % 10 ** digits;
  return code.toString().padStart(digits, "0");
};
