import { createHash } from "node:crypto";

import { Redacted } from "effect";
import { select } from "pool-routing";
import type { Route, Selection, Window } from "pool-routing";

// Exact canonical IDs from CLIProxyAPI v8.1.29's Claude catalog. A new
// spelling keeps both family limits until its scope is established.
const family = new Map<string, "opus" | "sonnet" | "other">([
  ["claude-3-5-haiku-20241022", "other"],
  ["claude-3-7-sonnet-20250219", "sonnet"],
  ["claude-fable-5", "other"],
  ["claude-fable-5-1", "other"],
  ["claude-fable-5-2", "other"],
  ["claude-haiku-4-5-20251001", "other"],
  ["claude-haiku-5-5", "other"],
  ["claude-opus-4-20250514", "opus"],
  ["claude-opus-4-1-20250805", "opus"],
  ["claude-opus-4-5-20251101", "opus"],
  ["claude-opus-4-6", "opus"],
  ["claude-opus-4-7", "opus"],
  ["claude-opus-4-8", "opus"],
  ["claude-opus-5", "opus"],
  ["claude-opus-5-5", "opus"],
  ["claude-sonnet-4-20250514", "sonnet"],
  ["claude-sonnet-4-5-20250929", "sonnet"],
  ["claude-sonnet-4-6", "sonnet"],
  ["claude-sonnet-5", "sonnet"],
  ["claude-sonnet-5-5", "sonnet"],
]);

// Apply only to an already validated set of reported counters.
export const claudeWindowApplies = (model: string, name: string) => {
  const known = family.get(model);
  if (known && name === "seven_day_opus") {
    return known === "opus";
  }
  if (known && name === "seven_day_sonnet") {
    return known === "sonnet";
  }
  return true;
};

const names = new Set([
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_oauth_apps",
  "seven_day_cowork",
]);
const slug = /^[a-z][a-z0-9-]{0,47}$/u;
const suffix = (bucket: string) => bucket.slice(bucket.lastIndexOf("-") + 1);

type Limits = Pick<Selection, "now" | "maxAgeMs" | "snapshot" | "estimate">;

const invalidTerms = (
  w: Window,
  name: string,
  observedAt: number,
  now: number
) =>
  w.shared ||
  w.cadence !== "fixed" ||
  w.timeZone !== undefined ||
  w.kind !== "quota" ||
  w.unit !== "basis_points" ||
  w.limit !== 10_000 ||
  w.observedAt !== observedAt ||
  w.periodMs !== (name === "five_hour" ? 18_000_000 : 604_800_000) ||
  !Number.isSafeInteger(w.resetAt) ||
  w.resetAt <= now ||
  w.resetAt - w.observedAt > w.periodMs;

// Only a provider zero can unlock this path. Check the complete reading,
// including every limit that will be omitted from the reservation.
export const fallbackRoute = (
  route: Route,
  input: Limits
): Route | undefined => {
  if (
    route.provider !== "claude" ||
    route.billing !== "quota" ||
    route.quotaScope !== undefined ||
    !family.has(route.model) ||
    !slug.test(route.account) ||
    route.windows.length > names.size
  ) {
    return;
  }
  const seen = new Set<string>();
  let scope: string | undefined;
  for (const w of route.windows) {
    const name = suffix(w.bucket);
    const prefix = w.bucket.slice(0, w.bucket.lastIndexOf("-"));
    scope ??= prefix;
    if (
      !names.has(name) ||
      seen.has(name) ||
      scope !== prefix ||
      !slug.test(prefix) ||
      invalidTerms(w, name, route.observedAt, input.now) ||
      (w.remaining === 0 && claudeWindowApplies(route.model, name))
    ) {
      return;
    }
    seen.add(name);
  }
  if (!seen.has("five_hour") || !seen.has("seven_day")) {
    return;
  }
  const positive = route.windows.filter((w) => w.remaining !== 0);
  if (
    positive.length === route.windows.length ||
    !select({
      ...input,
      pin: undefined,
      routes: [{ ...route, windows: positive }],
    })
  ) {
    return;
  }
  return {
    ...route,
    windows: route.windows.filter((w) =>
      claudeWindowApplies(route.model, suffix(w.bucket))
    ),
  };
};

// Never give a zero-scoring account a positive rank or a session preference.
export const lastResort = (input: Selection) => {
  let best: { route: Route; full: Route } | undefined;
  let fewest = Number.POSITIVE_INFINITY;
  for (const route of input.routes) {
    const candidate = fallbackRoute(route, input);
    if (!candidate) {
      continue;
    }
    const count =
      input.snapshot.streams.find(
        (s) => s.provider === route.provider && s.account === route.account
      )?.count ?? 0;
    if (
      !best ||
      count < fewest ||
      (count === fewest && route.account.localeCompare(best.route.account) < 0)
    ) {
      best = { route: candidate, full: route };
      fewest = count;
    }
  }
  return best;
};

// The private socket authenticates the sender. This fixed-size fingerprint
// binds its successful preflight to the exact same reading in the sidecar.
// V1 requires the fixed terms checked above and one common observation time.
export const fallbackProof = (route: Route) => {
  const terms = route.windows
    .map((w) =>
      [
        w.bucket,
        w.periodMs,
        w.resetAt,
        w.remaining,
        Number(claudeWindowApplies(route.model, suffix(w.bucket))),
      ].join(":")
    )
    .toSorted();
  const fields = [
    "v1",
    route.provider,
    route.account,
    route.model,
    route.observedAt,
    ...terms,
  ];
  return Redacted.make(
    createHash("sha256").update(fields.join("|")).digest("hex")
  );
};
