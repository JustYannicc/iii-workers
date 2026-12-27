import { createHash } from "node:crypto";

import { Redacted } from "effect";
import { select } from "pool-routing";
import type { Route, Selection } from "pool-routing";
import {
  bucketNames,
  claudeWindowApplies,
  limitsFor,
  positiveClaudeWindows,
} from "pool-routing/claude-windows";

export { claudeWindowApplies } from "pool-routing/claude-windows";

const slug = /^[a-z][a-z0-9-]{0,47}$/u;
const suffix = (bucket: string) => bucket.slice(bucket.lastIndexOf("-") + 1);

type Limits = Pick<
  Selection,
  "now" | "maxAgeMs" | "snapshot" | "estimate" | "cost"
>;

// Only a provider zero can unlock this path, and only if it is another
// family's. `select` checks the complete reading, but any zero closes an
// account there, so it sees the empty weeks as not quite empty.
export const fallbackRoute = (
  route: Route,
  input: Limits
): Route | undefined => {
  if (
    !slug.test(route.account) ||
    !positiveClaudeWindows(route, input.now, bucketNames()) ||
    !select({
      ...input,
      pin: undefined,
      routes: [
        {
          ...route,
          windows: route.windows.map((w) =>
            w.remaining === 0 ? { ...w, remaining: 1 } : w
          ),
        },
      ],
    })
  ) {
    return;
  }
  return { ...route, windows: limitsFor(route, input.now) };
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
