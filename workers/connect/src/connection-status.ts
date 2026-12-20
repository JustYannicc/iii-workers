import type { Service } from "./contracts.ts";

/** Whether this service may start a sign-in or be added to an account. */
export const canConnect = (service: Pick<Service, "connecting">) =>
  service.connecting?.not_yet === undefined;

/** Why nobody can connect a suite yet: only when every service of it waits for something. */
export const notYetOf = (
  members: readonly Pick<Service, "connecting" | "name">[]
): string | undefined => {
  const waits = members
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((member) => member.connecting?.not_yet);
  const [first] = waits;
  return first !== undefined && waits.every((each) => each !== undefined)
    ? first
    : undefined;
};

/** Shared by the account's reason and the console's own failure message. */
export const blockedSiteWords = <Name extends string>(name: Name) =>
  `This server's address settings no longer allow this ${name} account's address. Signing in again won't help: the server's address settings need to include it.` as const;
