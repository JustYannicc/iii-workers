// Names connect gives secrets it keeps for a key a person gave on the page: the name the page used
// to save under, and the one connect keeps a pasted key under. Every other name connect makes lives
// beside what makes it (client-secrets.ts, kept-client-secrets.ts, input-names.ts, mcp-clients.ts,
// token-store.ts); declared-names.ts reserves them all, by calling these.

/**
 * The name the page saved a service's key under, before connect kept keys itself: one name per
 * service id, since a service id holds only letters, digits and dashes and each dash becomes one
 * underscore.
 */
export const savedKeyName = (service: string) =>
  `${service.toUpperCase().replaceAll("-", "_")}_MAIN_KEY`;

/** The name the page used to save under, when a run of dashes became a single underscore. */
export const formerSavedKeyName = (service: string) =>
  `${service.toUpperCase().replaceAll(/[^A-Z0-9]+/gu, "_")}_MAIN_KEY`;

/** A key kept for the page: named for the suite and nothing the person is shown. */
export const keptKeyName = (suite: string) =>
  `${suite.toUpperCase().replaceAll(/[^A-Z0-9]+/gu, "_")}_KEY_${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
