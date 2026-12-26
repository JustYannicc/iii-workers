// Accounts that serve although their due sign-in could not be renewed yet, as
// the proxy names them beside its inventory. Kept with that exact array, as
// usage-shape.ts does, and passed on by position, never by name.
import type { Route } from "pool-routing";

import type { ExpectedSlot } from "./client.ts";

export const renewalsHeader = "x-pool-renewals";
const reasons = [
  "route_closed",
  "provider_busy",
  "provider_blocks",
  "client_refused",
  "account_busy",
  "secret_store",
  "waits_for_others",
  "lost",
  "unconfirmed",
] as const;

export interface RenewalTrouble {
  /** The account's place in the deployment's accounts file, from one. */
  readonly position: number;
  readonly provider: string;
  readonly reason: (typeof reasons)[number];
  /** When its access ends, in Unix milliseconds. It can have ended. */
  readonly until: number;
}

/** It is out, not merely late. */
export const isGone = ({ reason }: RenewalTrouble) =>
  reason === "lost" || reason === "unconfirmed";

const entry =
  /^(?<account>[a-z][a-z0-9-]{0,47})=(?<reason>[a-z_]+),(?<until>\d{1,15})$/u;

/** Undefined for a header that is missing or not entirely understood. */
export const readTroubles = (
  raw: string | null,
  slots: readonly ExpectedSlot[]
): readonly RenewalTrouble[] | undefined => {
  const [version, ...parts] = raw?.split(";") ?? [];
  if (version !== "v1" || parts.length > slots.length) {
    return;
  }
  const found: RenewalTrouble[] = [];
  for (const part of parts) {
    const { account, reason, until } = entry.exec(part)?.groups ?? {};
    const index = slots.findIndex((slot) => slot.account === account);
    const known = reasons.find((each) => each === reason);
    const slot = slots[index];
    if (!slot || !known || found.some((row) => row.position === index + 1)) {
      return;
    }
    found.push({
      position: index + 1,
      provider: slot.provider,
      reason: known,
      until: Number(until),
    });
  }
  return found;
};

const kept = new WeakMap<
  readonly Route[],
  readonly RenewalTrouble[] | undefined
>();
export const rememberTroubles = (
  routes: readonly Route[],
  raw: string | null,
  slots: readonly ExpectedSlot[]
) => {
  kept.set(routes, readTroubles(raw, slots));
};
export const renewalTroubles = (routes: readonly Route[]) => kept.get(routes);
