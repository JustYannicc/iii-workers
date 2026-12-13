// What binds a write to the page a person approved. A `preview` step reads what the person is to
// be shown (the order, its price, where it goes). In a write run without an approval for it, the
// run stops right there and returns the preview with its digest. The service worker shows the
// preview, records the person's allow for exactly those words, and runs the same steps again
// with `intent.approved`; the run goes on past the preview only if the page shows exactly what
// was previewed, under the same steps and the same words, and anything else is NotAsAgreed with
// nothing after it run. web-sessions cannot
// know a person approved: the digest proves only that the page did not change.
import { createHash } from "node:crypto";

import type { Schema } from "effect";

import { NotAsAgreed } from "./contracts.ts";
import type { Intent, Step } from "./contracts.ts";

/** JSON with every object's keys in order, so equal values always hash alike. */
export const canonical = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  // A key without a value is no key, as it is once the value has been through JSON.
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
};

/**
 * A preview's digest: what the page showed, bound to the site, the account, the preview's name,
 * every step of the run (those after the preview included) and the words of `intent.write`. An
 * approval given for one account, one preview, other steps or other words never passes for
 * another.
 */
export const digestOf = (bound: {
  readonly site: string;
  readonly account: string;
  readonly as: string;
  readonly value: Schema.Json;
  readonly steps: readonly Step[];
  readonly write: string;
}): string => createHash("sha256").update(canonical(bound)).digest("hex");

/**
 * A json write's digest: the request exactly as it is sent (method, path, query, body and host),
 * bound to the site and the account. An approval built for one request never passes for another.
 */
export const requestDigestOf = (bound: {
  readonly site: string;
  readonly account: string;
  readonly method: string;
  readonly path: string;
  readonly query?: Readonly<Record<string, string>> | undefined;
  readonly body?: unknown;
  readonly origin?: string | undefined;
  readonly nonce?: string | undefined;
}): string =>
  createHash("sha256")
    .update(canonical({ json: true, ...bound }))
    .digest("hex");

/**
 * What a run does at a preview: goes on (a read run, or an approved preview the page still
 * shows), stops (a write run with no approval for it), or fails NotAsAgreed.
 */
export const atPreview = (
  intent: Intent,
  site: string,
  step: number,
  as: string,
  digest: string
) => {
  if (intent === "read") {
    return "go" as const;
  }
  const approved = intent.approved?.[as];
  if (approved === undefined) {
    return "stop" as const;
  }
  return approved === digest
    ? ("go" as const)
    : new NotAsAgreed({
        expected: "the preview the person approved",
        found: "a page that differs from it",
        site,
        step,
      });
};
