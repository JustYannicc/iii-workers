// CloakHQ's build manifests, checked without the network: which platform the browser is on, and
// whether a SHA256SUMS is signed by CloakHQ, names the version asked for, and names the archive.
import { createPublicKey, verify } from "node:crypto";

/**
 * CloakHQ's Ed25519 key for its build manifests, base64 of the raw 32 bytes, as its own wrapper
 * pins it (`BINARY_SIGNING_PUBKEYS` in cloakbrowser/config.py).
 */
export const CLOAKHQ_SIGNING_KEY =
  "MKFKwIhUcKWq5xTuNA0Ovg99njcDEcEJvmWYYhApvaU=";

/** The platforms CloakHQ builds for Linux, by the browser's `os` and `arch` (Rust's names). */
const PLATFORMS = new Map([
  ["linux/aarch64", "linux-arm64"],
  ["linux/x86_64", "linux-x64"],
]);

/** The same, as CloakHQ tags them. */
export const TAGS: readonly string[] = [...PLATFORMS.values()];

/** CloakHQ's platform tag for the browser's machine, or undefined when it has no Linux build. */
export const platformTag = (os: string, arch: string): string | undefined =>
  PLATFORMS.get(`${os}/${arch}`);

const VERSION = /^[0-9]+(?:\.[0-9]+){3,4}$/u;

/** A version as CloakHQ numbers its builds: four or five dot-separated numbers. */
export const isVersion = (version: string): boolean => VERSION.test(version);

/** The archive the manifest names for `tag`. */
export const archiveName = (tag: string): string =>
  `cloakbrowser-${tag}.tar.gz`;

/** Why a manifest is not accepted. */
export type ManifestProblem =
  | "signature_invalid"
  | "version_mismatch"
  | "archive_missing";

// An Ed25519 public key as DER SubjectPublicKeyInfo is this prefix and the raw 32 bytes.
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const SHA256 = /^[0-9a-f]{64}$/u;

/** Whether `signature` (base64 of a raw 64-byte signature) signs `manifest` with `key`. */
export const signedBy = (
  manifest: Uint8Array,
  signature: string,
  key: string
): boolean => {
  const raw = Buffer.from(key, "base64");
  const sig = Buffer.from(signature.trim(), "base64");
  if (raw.length !== 32 || sig.length !== 64) {
    return false;
  }
  const publicKey = createPublicKey({
    format: "der",
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    type: "spki",
  });
  return verify(null, manifest, publicKey, sig);
};

/**
 * The archive's SHA-256 when `manifest` is signed by `key`, its first line is `version=<version>`
 * (so an older signed manifest cannot stand in for a newer build), and it names one archive for
 * `tag`; else why not.
 */
export const archiveSha256 = (
  manifest: Uint8Array,
  signature: string,
  version: string,
  tag: string,
  key: string = CLOAKHQ_SIGNING_KEY
): { sha256: string } | { problem: ManifestProblem } => {
  if (!signedBy(manifest, signature, key)) {
    return { problem: "signature_invalid" };
  }
  const lines = Buffer.from(manifest).toString("utf-8").split(/\r?\n/u);
  if (lines[0] !== `version=${version}`) {
    return { problem: "version_mismatch" };
  }
  const name = archiveName(tag);
  const sums = lines.flatMap((line) => {
    const [sum, file] = line.trim().split(/\s+/u);
    return sum !== undefined &&
      SHA256.test(sum) &&
      file?.replace(/^\*/u, "") === name
      ? [sum]
      : [];
  });
  const [only] = sums;
  return sums.length === 1 && only !== undefined
    ? { sha256: only }
    : { problem: "archive_missing" };
};
