// An Amazon device account's identity as connect stores it. Amazon's customer id is an account
// number, and with a voucher the device's serial and type are key material: the three live in the
// sign-in's grant in the token store, which only connect reads. The record in `state`, which any
// worker on the engine can read, holds the opaque id in the customer id's place, marked
// `identity_hashed`, and no `client_id` (the hex of the serial and the type).
import { createHash } from "node:crypto";

import { Context, Option, Struct } from "effect";
import type { Effect } from "effect";

import type { ServiceUnavailable } from "./contracts.ts";
import type { Grant } from "./grant.ts";

/** Keeps an account's opaque id apart from any other hash of the same number. */
const OPAQUE_PREFIX = "connect/account-identity/v1\u0000";

/**
 * A vendor's account number as it leaves connect: SHA-256 of a fixed prefix and the number, as
 * hex. The same number always gives the same id, so a worker can still tell two people apart.
 */
export const opaqueId = (id: string): string =>
  createHash("sha256").update(`${OPAQUE_PREFIX}${id}`).digest("hex");

/** The facts of the device an Amazon device sign-in registered as, as its grant keeps them. */
export type DeviceFacts = NonNullable<Grant["device"]>;

/** Reads the device facts an account's grant keeps: Credentials' `device`, given to accounts.ts. */
export class DeviceGrants extends Context.Service<
  DeviceGrants,
  {
    readonly facts: (
      service: string,
      account: string
    ) => Effect.Effect<Option.Option<DeviceFacts>, ServiceUnavailable>;
  }
>()("connect/DeviceGrants") {}

interface Identity {
  readonly id: string;
  readonly name: string;
}

/**
 * An identity whose id is the vendor's `number`, as it is stored: the opaque id in its place, and
 * in the name's too when the vendor gave no name and connect kept the number as one. `opaque` is
 * the number's opaque id, when the caller has it already.
 */
export const hashedIdentity = (
  identity: Identity,
  number: string,
  opaque: string = opaqueId(number)
): Identity => ({
  id: opaque,
  name: identity.name === number ? opaque : identity.name,
});

/** What a stored record says of whose it is. */
interface Owned {
  readonly identity: Identity;
  readonly identity_hashed?: true;
}

/**
 * Which records are `person`'s, `person` being the id the service gave. A record marked
 * `identity_hashed` holds the opaque id, and is compared with the person's opaque id alone. An
 * unmarked one holds the id itself, or, written back by a connect from before the mark, the opaque
 * id without its mark: either is the person's. That compares with the person's own hash, never
 * judges an id by its shape. The opaque id is worked out once, and only when a record needs it.
 */
export const personMatcher = (person: string) => {
  let opaque: string | undefined;
  const hashed = () => {
    opaque ??= opaqueId(person);
    return opaque;
  };
  return (record: Owned): boolean =>
    record.identity_hashed === true
      ? record.identity.id === hashed()
      : record.identity.id === person || record.identity.id === hashed();
};

/** What a record of an Amazon device sign-in keeps that this rewrite touches. */
interface DeviceRecord extends Owned {
  readonly client_id?: string;
  readonly sites?: readonly string[];
}

/**
 * Whether a record is an Amazon device account's still holding the customer id or the device: one
 * not marked `identity_hashed`. Only such a sign-in records the stores it was connected for
 * (`sites`), and every one has since the first connect that made one.
 */
export const awaitsHashing = (record: DeviceRecord): boolean =>
  record.sites !== undefined && record.identity_hashed !== true;

/** The customer a grant keeps, with its opaque id, worked out once. */
export interface Customer {
  readonly id: string;
  readonly opaque: string;
}

/**
 * The customer of a grant that keeps the whole device: the customer id, the serial and the type.
 * None when it keeps no device, or only part of one.
 */
export const customerOf = (
  facts: Option.Option<DeviceFacts>
): Option.Option<Customer> =>
  facts.pipe(
    Option.filter(
      (device) =>
        device.customer_id !== "" && device.serial !== "" && device.type !== ""
    ),
    Option.map((device) => ({
      id: device.customer_id,
      opaque: opaqueId(device.customer_id),
    }))
  );

/**
 * The record with the customer id and the device moved out, for the grant's `customer`: the opaque
 * id in its identity, marked, and no `client_id`. The record must name that customer: by the
 * customer id itself, or, once a connect from before this rewrite wrote a hashed record back
 * without its mark, by its opaque id. None for another customer: the record stays as it is.
 */
export const hashedRecord = <R extends DeviceRecord>(
  record: R,
  customer: Customer
): Option.Option<
  Omit<R, "client_id"> & {
    readonly identity: Identity;
    readonly identity_hashed: true;
  }
> =>
  record.identity.id === customer.id || record.identity.id === customer.opaque
    ? Option.some({
        ...Struct.omit(record, ["client_id"]),
        identity: hashedIdentity(record.identity, customer.id, customer.opaque),
        identity_hashed: true,
      })
    : Option.none();
