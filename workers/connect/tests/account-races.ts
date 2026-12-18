// What another writer does to a stored account between two of connect's own writes: here, right
// after a sign-in's token is written and before its account record is, the window a renewal's
// last check has to hold across.
import type { AccountRecord } from "../src/accounts.ts";
import { tokenName } from "../src/token-store.ts";
import type { World } from "./harness.ts";

/** Once the token of `service`'s `account` is written, change the stored account as `change` says. */
const atTokenWrite = (
  world: World,
  service: string,
  account: string,
  change: (stored: AccountRecord) => AccountRecord | undefined
) => {
  const name = tokenName(service, account);
  world.afterWrite = (written) => {
    if (written === name) {
      world.afterWrite = undefined;
      world.changeAccount(service, account, change);
    }
  };
};

/** The account is removed right after its sign-in's token is written. */
export const removedAtTokenWrite = (
  world: World,
  service: string,
  account: string
) => {
  atTokenWrite(world, service, account, (): undefined => undefined);
};

/** `off` is turned off for the account right after its sign-in's token is written. */
export const narrowedAtTokenWrite = (
  world: World,
  service: string,
  account: string,
  off: string
) => {
  atTokenWrite(world, service, account, (record) => {
    const { [off]: _off, ...on } = record.on ?? {};
    return { ...record, on };
  });
};

/** The account is removed and made again under its name, with the same services on, right after its sign-in's token is written. */
export const remadeAtTokenWrite = (
  world: World,
  service: string,
  account: string
) => {
  atTokenWrite(world, service, account, (record) => ({
    ...record,
    account_id: "made-again",
    connected_at: "2026-01-01T00:00:00.000Z",
  }));
};
