// Accounts that serve although their due sign-in could not be renewed yet, as
// the proxy names them beside its inventory. Kept with that exact array, as
// usage-shape.ts does, and passed on by position, never by name.
import type { Route } from "pool-routing";

import type { ExpectedSlot } from "./client.ts";
import { readNamed } from "./named-accounts.ts";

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

const parse = (detail: string) => {
  const { reason, until } =
    /^(?<reason>[a-z_]+),(?<until>\d{1,15})$/u.exec(detail)?.groups ?? {};
  const known = reasons.find((each) => each === reason);
  return known && { reason: known, until: Number(until) };
};

/** Undefined for a header that is missing or not entirely understood. */
export const readTroubles = (
  raw: string | null,
  slots: readonly ExpectedSlot[]
): readonly RenewalTrouble[] | undefined => readNamed(raw, slots, parse);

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
