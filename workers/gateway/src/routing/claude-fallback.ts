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

type Limits = Pick<
  Selection,
  "now" | "maxAgeMs" | "snapshot" | "estimate" | "cost"
>;

/** The limits that must still have something left for a last resort. None if
 * another family's empty week is not the only zero. */
const positiveWindows = (route: Route, now: number) => {
  let scope: string | undefined;
  return slug.test(route.account)
    ? positiveClaudeWindows(route, now, (w) => {
        const prefix = w.bucket.slice(0, w.bucket.lastIndexOf("-"));
        scope ??= prefix;
        return scope === prefix && slug.test(prefix)
          ? suffix(w.bucket)
          : undefined;
      })
    : undefined;
};

/** The limits that keep the account from serving this model, last resort
 * included: another family's empty week is none, also while an own one is
 * empty too. */
export const bindingWindows = (route: Route, now: number) => {
  const served = positiveWindows(
    {
      ...route,
      windows: route.windows.map((w) =>
        w.remaining === 0 && claudeWindowApplies(route.model, suffix(w.bucket))
          ? { ...w, remaining: 1 }
          : w
      ),
    },
    now
  );
  return served
    ? route.windows.filter((w) => served.some((s) => s.bucket === w.bucket))
    : route.windows;
};

// A seat without a common week is known by the weeks of single families. Its
// only one can be the empty one, so keep that in the reading that is judged,
// with room, instead of leaving it out.
const judged = (route: Route, positive: Route["windows"]) =>
  route.noWeek === true
    ? route.windows.map((w) =>
        w.remaining === 0 ? { ...w, remaining: w.limit } : w
      )
    : positive;

// Only a provider zero can unlock this path. Check the complete reading,
// including every limit that will be omitted from the reservation.
export const fallbackRoute = (
  route: Route,
  input: Limits
): Route | undefined => {
  const positive = positiveWindows(route, input.now);
  if (
    !positive ||
    !select({
      ...input,
      pin: undefined,
      routes: [{ ...route, windows: judged(route, positive) }],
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
