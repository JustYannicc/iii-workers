import { isEmail } from "../../src/identity-filter.ts";
import { isDetail, isMadeFrom } from "./personal.ts";
import type { Account, ServiceEntry } from "./suites.ts";

// A provisional name from a paste, an opaque key identity, a hash or a record id.
const MACHINE =
  /^(?:new-[\da-f]+|key:.*|[\da-f]{16,}|\d+|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/iu;

export const readable = (text: string | undefined): string | undefined => {
  const name = text?.trim();
  return name !== undefined && name !== "" && !MACHINE.test(name)
    ? name
    : undefined;
};

export const identityName = (account: Account) => {
  const { identity, identity_unknown } = account;
  // Only connect's own placeholder shapes: its marker, a key's opaque id and the
  // `<service>:<label>` id a web account is given. A vendor may use one value as id
  // and name (Home Assistant's location name), and connect makes labels from vendor
  // names, so neither equality says anything; a name that is only a service slug is
  // caught where names are chosen (accountNames).
  if (
    identity_unknown ||
    identity.id.startsWith("key:") ||
    identity.id === `${account.service}:${account.account}`
  ) {
    return;
  }
  return readable(identity.name);
};

/** An account as the list has it, with what connect displays it by. */
type Displayed = Account & { readonly display_name?: string };

/**
 * An account's email, or its phone number, which counts as one here: the page reads it nowhere else.
 * Older lists may give an email only as the user beside a key. A title replaces display_name.
 */
export const emailOf = (account: Displayed): string | undefined =>
  [
    account.identity.email,
    identityName(account),
    account.user !== undefined && isEmail(account.user)
      ? account.user
      : undefined,
    account.named === true || account.title !== undefined
      ? undefined
      : account.display_name,
  ].find(isDetail);

/**
 * The same for a website, which connect knows by its own name alone: the email of the app's account it
 * was signed in for, else of the only one its name can have been made from.
 */
const emailAtApp = (
  { account, app_account: tied }: Account,
  atApp: readonly Account[]
): string | undefined => {
  const emails = atApp
    .filter((each) =>
      tied === undefined
        ? isMadeFrom(account, emailOf(each) ?? "")
        : each.account === tied
    )
    .flatMap((each) => emailOf(each) ?? []);
  return new Set(emails).size === 1 ? emails[0] : undefined;
};

// Match labelFrom in keys.ts, including the space it leaves for a numeric suffix.
const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 28)
    .replaceAll(/-+$/gu, "");

export const accountNames = (
  account: Displayed,
  service: string,
  members: readonly { readonly name: string; readonly id: string }[],
  peers: readonly Account[],
  /** For a website that belongs to an app: the app's accounts (accountsAtApp). */
  atApp: readonly Account[] = []
) => {
  const generated = (text: string) => {
    const base = text.replace(/-\d+$/u, "");
    return (
      base === slugOf(service) ||
      members.some(
        (member) => member.id === base || slugOf(member.name) === base
      )
    );
  };
  const identity = (row: Account) => {
    const vendor = identityName(row);
    return vendor !== undefined && !generated(vendor) ? vendor : undefined;
  };
  const who = identity(account);
  const named = account.named === true;
  const display = readable(account.display_name);
  // Older lists lack display_name. Number only anonymous accounts, in connection
  // order, with the label breaking ties independently of how the page is sorted.
  const earlier =
    !named && who === undefined && display === undefined
      ? peers.filter(
          (peer) =>
            (peer.connected_at < account.connected_at ||
              (peer.connected_at === account.connected_at &&
                peer.account < account.account)) &&
            peer.named !== true &&
            identity(peer) === undefined
        ).length
      : 0;
  const names = {
    displayName: display,
    ...(account.from_email === true && { fromEmail: true }),
    email: emailOf(account) ?? emailAtApp(account, atApp),
    serviceName: earlier === 0 ? service : `${service} ${earlier + 1}`,
    named,
    who: account.identity.name,
    whoUnknown: who === undefined,
  };
  // Named after its service alone, by connect or here: the row says that name already.
  const shown = slugOf(display ?? names.serviceName);
  if (
    named ||
    (display === undefined && who !== undefined) ||
    !generated(shown)
  ) {
    return names;
  }
  const count = /-(?<nth>\d+)$/u.exec(shown)?.groups?.nth;
  return {
    ...names,
    nameless: {
      addedAt: account.connected_at,
      name: count === undefined ? "Account" : `Account ${count}`,
      service,
    },
  };
};

/** The accounts of the app that a website belongs to. */
export const accountsAtApp = (
  members: readonly ServiceEntry[],
  services: readonly ServiceEntry[],
  accounts: readonly Account[]
): readonly Account[] => {
  const apps = new Set(
    members.map(({ connecting }) => connecting?.part_of ?? "")
  );
  const suites = new Set(
    services.flatMap(({ id, suite }) => (apps.has(id) ? [suite] : []))
  );
  return accounts.filter(({ service }) => suites.has(service));
};

/**
 * Who they are. Connect names a website's account like the app's (src/web-links.ts), so its name can
 * be made from an email it doesn't have itself.
 */
export const appNamesOf = (
  atApp: readonly Account[]
): { readonly appNames?: readonly string[] } =>
  atApp.length === 0
    ? {}
    : { appNames: atApp.map(({ identity }) => identity.name) };
