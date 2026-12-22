import { createHash } from "node:crypto";

import { Redacted } from "effect";
import { select } from "pool-routing";
import type { Route, Selection } from "pool-routing";
import {
  claudeWindowApplies,
  positiveClaudeWindows,
} from "pool-routing/claude-windows";

export { claudeWindowApplies } from "pool-routing/claude-windows";

const slug = /^[a-z][a-z0-9-]{0,47}$/u;
const suffix = (bucket: string) => bucket.slice(bucket.lastIndexOf("-") + 1);

type Limits = Pick<Selection, "now" | "maxAgeMs" | "snapshot" | "estimate">;

// Only a provider zero can unlock this path. Check the complete reading,
// including every limit that will be omitted from the reservation.
export const fallbackRoute = (
  route: Route,
  input: Limits
): Route | undefined => {
  if (!slug.test(route.account)) {
    return;
  }
  let scope: string | undefined;
  const positive = positiveClaudeWindows(route, input.now, (w) => {
    const prefix = w.bucket.slice(0, w.bucket.lastIndexOf("-"));
    scope ??= prefix;
    return scope === prefix && slug.test(prefix) ? suffix(w.bucket) : undefined;
  });
  if (
    !positive ||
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
        w.resetAt ?? 0,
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
