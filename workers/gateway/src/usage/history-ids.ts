import { createHash, createHmac } from "node:crypto";

import * as Redacted from "effect/Redacted";

export type HistoryKey = Redacted.Redacted<Buffer>;

/** Keep the identifier's kind. Key the old digest so existing history can be upgraded in place. */
export const protectHistoryId = (key: HistoryKey, id: string) => {
  const prefix = id.slice(0, id.indexOf(":"));
  const kind = prefix === "event-sha256" ? "event" : prefix;
  const tag = kind === "request" ? "request-hmac" : kind;
  const hmac = createHmac("sha256", Redacted.value(key))
    .update(id)
    .digest("hex");
  return `${tag}:${hmac}`;
};

export const digest = (...parts: readonly (string | number)[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export const historyEventId = (sourceId: string) =>
  `event-sha256:${createHash("sha256").update(sourceId).digest("hex")}`;

const proxyIndex = /^[0-9a-f]{16}$/u;

export const legacySnapshotId = (snapshot: string) =>
  `import:${digest(snapshot.trim().toLowerCase())}`;

export const importedAccountId = (key: HistoryKey, snapshot: string) =>
  protectHistoryId(key, legacySnapshotId(snapshot));

/** The proxy uses the first eight SHA-256 bytes as lowercase hex. Other IDs are unknown.
 * The "auth_index" prefix is a fixed public domain separator for the SHA-256 hash.
 */
export const historyAccountId = (key: HistoryKey, index: string) => {
  const value = index.trim();
  return value === "" || proxyIndex.test(value)
    ? value
    : protectHistoryId(key, `unknown:${digest("auth_index", value)}`);
};

// '#' cannot occur in a valid identifier. Reads group hashed names under the unknown label.
export const PRIVATE_HISTORY_NAME_PREFIX = "#hmac:";
const publicName = /^[a-z0-9][a-z0-9._:-]*(?:\/[a-z0-9][a-z0-9._:-]*)?$/u;
const drivePath = /^[a-z]:\//u;
const keyPrefix = /^(?:sk-|gh[pousr]_|github_pat_|xox|akia)/u;
const hexToken = /[a-f0-9]{20,}/u;
const hasVowel = /[aeiou]/u;

const looksLikeKey = (part: string) =>
  keyPrefix.test(part) ||
  hexToken.test(part) ||
  (part.length >= 20 && (!hasVowel.test(part) || !part.includes("-")));

const isPublicName = (name: string) =>
  name.length <= 80 &&
  publicName.test(name) &&
  !drivePath.test(name) &&
  !name.split("/").some(looksLikeKey);

/** A plain identifier stays readable; anything else is keyed, so it cannot be found by guessing. */
export const historyName = (key: HistoryKey, name: string) =>
  name === "" || isPublicName(name)
    ? name
    : `${PRIVATE_HISTORY_NAME_PREFIX}${createHmac("sha256", Redacted.value(key)).update(`name:${name}`).digest("hex")}`;
