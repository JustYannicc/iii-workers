// Kept apart from event-safe.ts, which reads this host's paths, so the browser-safe contract
// entry (contract-entry.ts) can use it without Node.

/** A plain object, not an array. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
