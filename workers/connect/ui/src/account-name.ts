import type { Account } from "../../src/contracts.ts";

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
  if (
    identity_unknown ||
    identity.id.startsWith("key:") ||
    (identity.id === identity.name && !identity.name.includes("@"))
  ) {
    return;
  }
  return readable(identity.name);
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
  account: Account & { readonly display_name?: string },
  service: string,
  members: readonly { readonly name: string; readonly id: string }[]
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
  const vendor = identityName(account);
  const who = vendor !== undefined && !generated(vendor) ? vendor : undefined;
  const label = readable(account.account);
  const named =
    account.named === true && label !== undefined && !generated(label);
  const display = readable(account.display_name);
  const fallback =
    display !== undefined && !generated(display) ? display : undefined;
  return {
    displayName: fallback,
    serviceName: service,
    named,
    who: account.identity.name,
    whoUnknown: who === undefined,
  };
};
