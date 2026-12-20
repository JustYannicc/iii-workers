// Bytes as Git sees them, with only what a browser has (Web Crypto, TextEncoder, btoa): a file's
// blob id is the vault's own name for its content, so the device and the engine compare files
// without sending them.

const encoder = new TextEncoder();
const HEX = "0123456789abcdef";

/** Git's blob id of `bytes`: SHA-1 of "blob <size>\0" and the bytes. */
export const blobId = async (bytes: Uint8Array) => {
  const header = encoder.encode(`blob ${bytes.length}\0`);
  const whole = new Uint8Array(header.length + bytes.length);
  whole.set(header, 0);
  whole.set(bytes, header.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", whole));
  let hex = "";
  for (const byte of digest) {
    hex += `${HEX[Math.floor(byte / 16)] ?? ""}${HEX[byte % 16] ?? ""}`;
  }
  return hex;
};

export const utf8 = (text: string) => encoder.encode(text);

/**
 * The bytes as UTF-8 text, or null when they are not text (invalid UTF-8 or a NUL byte). A byte
 * order mark is kept, so the text encodes back to exactly these bytes.
 */
export const asText = (bytes: Uint8Array): string | null => {
  if (bytes.includes(0)) {
    return null;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes
    );
  } catch {
    return null;
  }
};

export const toBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x80_00) {
    binary += String.fromCodePoint(...bytes.subarray(at, at + 0x80_00));
  }
  return btoa(binary);
};

export const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text), (character) => character.codePointAt(0) ?? 0);
