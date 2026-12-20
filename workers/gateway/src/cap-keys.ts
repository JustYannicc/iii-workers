import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

import type { KeyCap } from "./cap-settings.ts";

// URLSearchParams repairs bad escapes and retains pairs Go discards. Reject these
// spellings before choosing a key. Other query fields are not client credentials.
const decode = (text: string) => decodeURIComponent(text.replaceAll("+", " "));
const queryKeys = (url: string) => {
  const keys = new Map<string, string>();
  const at = url.indexOf("?");
  if (at === -1) {
    return keys;
  }
  for (const pair of url.slice(at + 1).split("&")) {
    const equal = pair.indexOf("=");
    const raw = equal === -1 ? pair : pair.slice(0, equal);
    let name;
    try {
      name = decode(raw);
    } catch {
      // Go ignores malformed names. They cannot decode to either key parameter.
      continue;
    }
    if (name !== "key" && name !== "auth_token") {
      continue;
    }
    if (keys.has(name) || pair.includes(";")) {
      return;
    }
    keys.set(name, equal === -1 ? "" : decode(pair.slice(equal + 1)));
  }
  return keys;
};

const headers = ["authorization", "x-api-key", "x-goog-api-key"];
export const invalidKeyHeader = (req: IncomingMessage) =>
  headers.some(
    (name) =>
      req.headersDistinct[name]?.some((value) => /[^ -~]/u.test(value)) ?? false
  );

// Check every location the proxy can choose. Never log a parsing exception or a key.
export const matchCap = (
  req: IncomingMessage,
  caps: ReadonlyMap<string, KeyCap>
) => {
  let query;
  try {
    query = queryKeys(req.url ?? "");
  } catch {
    return "invalid";
  }
  if (query === undefined || invalidKeyHeader(req)) {
    return "invalid";
  }
  const values = req.headersDistinct;
  const keys = [
    values.authorization?.[0]?.replace(/^bearer +/iu, "").trim(),
    values["x-goog-api-key"]?.[0],
    values["x-api-key"]?.[0],
    ...query.values(),
  ];
  let found: KeyCap | undefined;
  for (const key of keys) {
    if (key === undefined || key === "") {
      continue;
    }
    const cap = caps.get(createHash("sha256").update(key).digest("hex"));
    if (cap !== undefined) {
      if (found !== undefined && found !== cap) {
        return "invalid";
      }
      found = cap;
    }
  }
  return found;
};
