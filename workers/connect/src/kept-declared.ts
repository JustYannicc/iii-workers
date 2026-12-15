// Whether what a discovered service declares its answers keep can be taken (answer-kept.ts): a
// worker may keep whatever fields of an answer it reads, but never one named like a credential.
import { Predicate } from "effect";

import { MOST_KEPT_DEPTH, namesIn } from "./answer-kept.ts";
import type { Service } from "./contracts.ts";
import { isCredentialName } from "./credential-text.ts";
import { say } from "./said.ts";
import type { Said } from "./said.ts";

/**
 * Why what a discovered service's answers keep cannot be taken: each path once, a path under the
 * service's origin with no query, no deeper than MOST_KEPT_DEPTH, and no field kept that is named
 * like a credential, is the item token's field, or is one the service withholds.
 */
export const whyNotKept = (api: Service["api"]): Said | undefined => {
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
  for (const { keeps, path } of discovered.answers ?? []) {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("?")) {
      return say("kept-declared.path");
    }
    if (seen.has(path)) {
      return say("kept-declared.twice");
    }
    seen.add(path);
    const { depth, names } = namesIn(keeps);
    if (depth > MOST_KEPT_DEPTH) {
      return say("kept-declared.too-deep", {
        count: depth,
        count2: MOST_KEPT_DEPTH,
      });
    }
    const credential = names.find((name) => {
      const lower = name.toLowerCase();
      return (
        isCredentialName(name) ||
        lower === tokenField.toLowerCase() ||
        withheld.has(lower)
      );
    });
    if (credential !== undefined) {
      return say("kept-declared.credential");
    }
  }
  return undefined;
};
