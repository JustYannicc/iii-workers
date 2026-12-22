import type { WindowReading } from "./readings.ts";

type Balance = Pick<
  WindowReading,
  "limit" | "remaining" | "observedAt" | "resetAt" | "periodMs"
>;

// A falling balance can hide a refill. The first reported clock must
// cover even the earliest draw seen while that counter had no date.
export const trackFirstReset = () => {
  const draws = new Map<string, number>();
  return (key: string, window: Balance) => {
    const first = draws.get(key);
    if (window.resetAt === null) {
      if (first === undefined && window.remaining !== window.limit) {
        draws.set(key, window.observedAt);
      }
      return true;
    }
    if (first === undefined) {
      return true;
    }
    draws.delete(key);
    return (
      window.periodMs !== null && window.resetAt - window.periodMs <= first
    );
  };
};
