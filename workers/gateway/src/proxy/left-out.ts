// Accounts that are read and left out on purpose, because use beyond their
// plan would be paid. Kept with that exact inventory, as usage-shape.ts does.
import { createHash } from "node:crypto";

import type { Route } from "pool-routing";
import { hasQuotaLeft } from "pool-routing/claude-windows";

import type { ExpectedSlot } from "./client.ts";
import { readNamed } from "./named-accounts.ts";

export const leftOutHeader = "x-pool-left-out";
const reasons = [
  "extra_usage_enabled",
  // Claude's page says that it is off, and its answers that it can be spent.
  "extra_usage_unclear",
  "credits_available",
] as const;

interface Place {
  /** The account's place in the deployment's accounts file, from one. */
  readonly position: number;
  readonly provider: string;
}
export interface LeftOut {
  readonly accounts: readonly (Place & {
    readonly reason: (typeof reasons)[number];
  })[];
  /** Subscriptions with a reading, and whether it has something left. */
  readonly read: readonly (Place & { readonly left: boolean })[];
  /** Places of the Claude accounts whose plan shows no weekly limit for all
   * models. The declaration cannot tell them, since it names the week anyway. */
  readonly withoutWeek: readonly number[];
  /** Changes with the accounts file, whose places name nobody afterwards. */
  readonly order: string;
}

const hasLeft = ({ model, windows }: Route) =>
  hasQuotaLeft(
    model,
    windows.map(({ bucket, remaining, shared }) => ({
      name: bucket.slice(bucket.lastIndexOf("-") + 1),
      remaining,
      shared,
    }))
  );

const kept = new WeakMap<readonly Route[], LeftOut>();
export const rememberLeftOut = (
  routes: readonly Route[],
  raw: string | null,
  slots: readonly ExpectedSlot[]
) => {
  const accounts = readNamed(raw, slots, (detail) => {
    const reason = reasons.find((each) => each === detail);
    return reason && { reason };
  });
  if (!accounts) {
    return;
  }
  const read = slots.flatMap(({ account, provider }, index) => {
    const own = routes.filter(
      (r) =>
        r.account === account &&
        r.billing === "quota" &&
        r.connected &&
        r.healthy
    );
    return own.length === 0
      ? []
      : [{ left: own.some(hasLeft), position: index + 1, provider }];
  });
  const withoutWeek = slots.flatMap(({ account }, index) =>
    routes.some((r) => r.account === account && r.noWeek === true)
      ? [index + 1]
      : []
  );
  const order = createHash("sha256")
    .update(JSON.stringify(slots.map(({ account }) => account)))
    .digest("hex")
    .slice(0, 16);
  kept.set(routes, { accounts, order, read, withoutWeek });
};
/** Undefined if the proxy said nothing that could be understood. */
export const leftOut = (routes: readonly Route[]) => kept.get(routes);
