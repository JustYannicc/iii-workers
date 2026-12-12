// What the page shows, as plain data: the services connect offers now, grouped by the sign-in they
// share (a suite), each with its accounts, their state, and the one action each offers. Only a
// service connect lists is shown, and connect lists only those whose worker is connected, so an
// account of a suite no running worker serves is not here either.
import type {
  Account,
  listAccounts,
  listServices,
  signIn,
} from "../../src/contracts.ts";

export type { Account } from "../../src/contracts.ts";

/** One service connect offers: an entry of what connect::services::list returns. */
export type ServiceEntry =
  (typeof listServices.output.Type)["services"][number];

/** What connect::accounts::sign-in takes. */
export type SignInInput = typeof signIn.input.Type;

/** What the page shows: the services a person can connect now, and every account. */
export interface Snapshot {
  readonly services: (typeof listServices.output.Type)["services"];
  readonly accounts: (typeof listAccounts.output.Type)["accounts"];
  /** Why connect's pages cannot trust who is asking now, when they cannot (connect::services::list). */
  readonly warning?: (typeof listServices.output.Type)["warning"];
}

/**
 * Where a click goes. `sign-in`: connect makes the link (connect::accounts::sign-in) and the tab
 * opens it. `page`: a link the page already has, to the sign-in page itself, which asks for what
 * the console does not (an API key's reference, a site's address).
 */
export type Action =
  | { readonly kind: "sign-in"; readonly input: SignInInput }
  | {
      readonly kind: "page";
      readonly url: string;
      /** The account the page signs in, when the link names one. */
      readonly account?: string;
    };

export interface TurnOn {
  readonly service: string;
  readonly name: string;
  readonly action: Action;
}

export interface AccountRow {
  readonly account: string;
  /** Who it is at the service: an email, a user name. */
  readonly who: string;
  readonly isDefault: boolean;
  readonly needsPerson: boolean;
  /** Why it needs a person, or why the last check did not go through. */
  readonly note?: string;
  /** The names of the suite's services it has on. */
  readonly on: readonly string[];
  readonly again: Action;
  readonly turnOn: readonly TurnOn[];
}

export interface SuiteRow {
  readonly id: string;
  readonly name: string;
  readonly takes: ServiceEntry["takes"];
  readonly services: readonly { readonly id: string; readonly name: string }[];
  readonly accounts: readonly AccountRow[];
  /** Connects the first account, or another one; a page link when the console cannot name it. */
  readonly connect: Action;
  /** Whether another account can be named here (a sign-in that asks the console nothing more). */
  readonly canName: boolean;
}

/** A service the console can start a sign-in for by itself: no key to pick, no site to ask for. */
const startsHere = (service: ServiceEntry) =>
  (service.takes === "sign_in" || service.takes === "web") &&
  service.site === undefined;

const actionFor = (service: ServiceEntry, account?: string): Action => {
  if (!startsHere(service)) {
    return { kind: "page", url: service.sign_in_url };
  }
  return {
    input:
      account === undefined
        ? { service: service.id }
        : { account, service: service.id },
    kind: "sign-in",
  };
};

const accountRow = (
  account: Account,
  members: readonly ServiceEntry[]
): AccountRow => {
  const on = members.filter((member) => account.services.includes(member.id));
  const [first] = members;
  const note = account.reason ?? account.last_error;
  return {
    account: account.account,
    // A key's account picks its key again on the sign-in page, and an MCP server's account starts
    // mcp-client's sign-in there.
    again:
      first !== undefined && first.takes !== "sign_in" && first.takes !== "web"
        ? { kind: "page", url: first.sign_in_url }
        : { account: account.account, kind: "page", url: account.sign_in_url },
    isDefault: account.default,
    needsPerson: account.status === "needs_sign_in",
    ...(note === undefined ? {} : { note }),
    on: on.map((member) => member.name),
    turnOn: members
      .filter((member) => !account.services.includes(member.id))
      .map((member) => ({
        action: actionFor(member, account.account),
        name: member.name,
        service: member.id,
      })),
    who: account.identity.name,
  };
};

/** The suites to show, by name, each with its accounts: the default first, then by name. */
export const suitesOf = (
  services: readonly ServiceEntry[],
  accounts: readonly Account[]
): readonly SuiteRow[] => {
  const bySuite = Map.groupBy(services, (service) => service.suite);
  return [...bySuite.entries()]
    .map(([id, members]): SuiteRow | undefined => {
      const sorted = members.toSorted((a, b) => a.name.localeCompare(b.name));
      const [first] = sorted;
      if (first === undefined) {
        return undefined;
      }
      return {
        accounts: accounts
          .filter((account) => account.service === id)
          .toSorted(
            (a, b) =>
              Number(b.default) - Number(a.default) ||
              a.account.localeCompare(b.account)
          )
          .map((account) => accountRow(account, sorted)),
        canName: startsHere(first),
        connect: actionFor(first),
        id,
        name: first.suite_name,
        services: sorted.map(({ id: service, name }) => ({
          id: service,
          name,
        })),
        takes: first.takes,
      };
    })
    .filter((suite): suite is SuiteRow => suite !== undefined)
    .toSorted((a, b) => a.name.localeCompare(b.name));
};

/** A name as connect would take it: lowercase letters, digits and dashes, 32 at most. */
export const tidyName = (given: string): string =>
  given
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 32);
