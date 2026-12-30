import type { RecordedMinute } from "../src/contracts.ts";

export type Route = (typeof RecordedMinute.Type)["routes"][number];

// What the made-up weeks of the installed pool look like. The file itself is put here by the run.
export const debits: (start: number) => Map<number, string>;
export const observations: (
  start: number,
  loads: Map<number, string>
) => Iterable<{
  at: number;
  routes: readonly (Route & { restriction: null })[];
}>;
export const bookings: (
  at: number,
  loads: Map<number, string>
) => {
  charges: readonly {
    amount: number;
    bucket: string;
    settledAt: number | null;
  }[];
};
export const current: (route: Route, at: number) => boolean;
