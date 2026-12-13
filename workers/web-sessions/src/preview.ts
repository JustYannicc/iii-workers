// What binds a write to the page a person approved. A `preview` step reads what the person is to
// be shown (the order, its price, where it goes). In a write run without an approval the run stops
// before its commit and returns what each preview read; the service worker shows it to the person,
// asks for their approval, and runs the same steps again with the approval the kit built from
// person-approval's proof. The run goes on past each preview only if the page reads exactly what
// the approval says it shows; anything else is NotAsAgreed with nothing after it run.
import { createHash } from "node:crypto";

import type { Schema } from "effect";

import { NotAsAgreed } from "./contracts.ts";
import type { Intent } from "./contracts.ts";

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
 * What a run does at a preview: goes on (a read run, or an approved write whose page reads exactly
 * what the approval says this preview shows), stops (a write without an approval), or fails
 * NotAsAgreed.
 */
export const atPreview = (
  intent: Intent,
  site: string,
  step: number,
  as: string,
  value: Schema.Json
) => {
  if (intent === "read") {
    return "go" as const;
  }
  if (intent.approval === undefined) {
    return "stop" as const;
  }
  const shows = intent.approval.shows[as];
  return shows !== undefined && canonical(shows) === canonical(value)
    ? ("go" as const)
    : new NotAsAgreed({
        expected: "the preview the person approved",
        found: "a page that differs from it",
        site,
        step,
      });
};
