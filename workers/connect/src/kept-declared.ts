// Whether what a discovered service declares its answers keep can be taken (answer-kept.ts): a
// worker may keep whatever fields of an answer it reads, but never one named like a credential.
import { Predicate } from "effect";

import { MOST_KEPT_DEPTH, namesIn } from "./answer-kept.ts";
import type { Service } from "./contracts.ts";

/** Words that make a field a credential's, whatever else its name says. */
const CREDENTIAL_WORDS = ["token", "secret", "password"] as const;

/**
 * Why what a discovered service's answers keep cannot be taken: each path once, a path under the
 * service's origin with no query, no deeper than MOST_KEPT_DEPTH, and no field kept that is named
 * like a credential, is the item token's field, or is one the service withholds.
 */
export const whyNotKept = (api: Service["api"]): string | undefined => {
  const { discovered } = api;
  if (discovered === undefined) {
    return undefined;
  }
  const tokenField = discovered.token
    .slice(discovered.token.lastIndexOf("/") + 1)
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");
  const withheld = new Set(
    (api.withhold ?? []).flatMap((entry) =>
      Predicate.isString(entry)
        ? [entry.toLowerCase()]
        : entry.fields.map((field) => field.toLowerCase())
    )
  );
  const seen = new Set<string>();
  for (const { keeps, path } of discovered.answers) {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("?")) {
      return `api.discovered.answers names ${path}: a path under api.base_url, with no query`;
    }
    if (seen.has(path)) {
      return `api.discovered.answers names ${path} twice`;
    }
    seen.add(path);
    const { depth, names } = namesIn(keeps);
    if (depth > MOST_KEPT_DEPTH) {
      return `api.discovered.answers keeps fields of ${path} ${depth} levels deep; at most ${MOST_KEPT_DEPTH}`;
    }
    const credential = names.find((name) => {
      const lower = name.toLowerCase();
      return (
        CREDENTIAL_WORDS.some((word) => lower.includes(word)) ||
        lower === tokenField.toLowerCase() ||
        withheld.has(lower)
      );
    });
    if (credential !== undefined) {
      return `api.discovered.answers keeps ${credential} of ${path}: a field named like a credential, or one withheld, is never kept`;
    }
  }
  return undefined;
};
