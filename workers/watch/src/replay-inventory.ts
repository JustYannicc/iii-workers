import type { Window } from "pool-routing";

import { replayPosition } from "./reading-order.ts";
import type { RouteReading, WindowReading } from "./readings.ts";

export type ObservedWindow = WindowReading &
  Window & {
    readonly resetAt: number;
    readonly reserved: number;
    readonly cadence: "fixed" | "calendar_day" | "calendar_month";
  };
export type ObservedRoute = Omit<RouteReading, "windows"> & {
  readonly windows: readonly ObservedWindow[];
};
export interface Frame {
  readonly at: number;
  readonly routes: readonly ObservedRoute[];
  readonly enrolled: number;
}
export interface Load {
  readonly model: string;
  /** Measured without a shorter limit. Only place it where none applies. */
  readonly weeklyOnly?: boolean;
  readonly amount: Readonly<Record<string, number>>;
}
export interface Step extends Frame {
  readonly work: readonly Load[];
}

const selectorAccount = (route: ObservedRoute) => {
  const rank = replayPosition(route);
  return rank === undefined
    ? route.account
    : `q${String(rank).padStart(12, "0")}${JSON.stringify(route.model)}`;
};

// Use synthetic IDs in a disjoint namespace for new independent accounts.
// Keep provider-wide caps on the original bucket even on a new route.
export const candidates = (
  step: Step,
  count: number,
  reference: string | undefined
) => {
  const accounts = Map.groupBy(step.routes, (r) => r.account);
  const template =
    reference === undefined ? undefined : accounts.get(reference);
  // Only the selector uses transient per-model positions. Keep aliases for
  // all history, template and window joins and keep generated IDs intact.
  const inventory = step.routes.map((route) => ({
    ...route,
    slot: JSON.stringify([route.provider, "observed", route.account]),
    aliases: [],
    restriction: null,
    account: selectorAccount(route),
  }));
  if (!template) {
    return inventory;
  }
  for (let i = accounts.size; i < count; i += 1) {
    for (const route of template) {
      inventory.push({
        ...route,
        aliases: [],
        restriction: null,
        slot: JSON.stringify([route.provider, "extra", i]),
        account: JSON.stringify(["extra", i]),
        streams: 0,
        windows: route.windows.map((w) =>
          w.shared
            ? w
            : {
                ...w,
                bucket: JSON.stringify(["extra", i, w.bucket]),
                remaining: w.limit,
                reserved: 0,
              }
        ),
      });
    }
  }
  return inventory;
};
