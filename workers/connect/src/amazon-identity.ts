// An Amazon device account's identity as connect stores it. Amazon's customer id is an account
// number, and with a voucher the device's serial and type are key material: the three live in the
// sign-in's grant in the token store, which only connect reads. The record in `state`, which any
// worker on the engine can read, holds the opaque id in the customer id's place, marked
// `identity_hashed`, and no `client_id` (the hex of the serial and the type). Its name is the one
// the person gave the account, or AMAZON_ACCOUNT_NAME: never Amazon's own.
import { createHash } from "node:crypto";

import { Context, Option, Struct } from "effect";
import type { Effect } from "effect";

import type { ServiceUnavailable } from "./contracts.ts";
import { isNamed } from "./display-name.ts";
import type { Grant } from "./grant.ts";

/** Keeps an account's opaque id apart from any other hash of the same number. */
const OPAQUE_PREFIX = "connect/account-identity/v1\u0000";

/** The opaque id as opaqueId writes it: SHA-256 as lowercase hex. */
const OPAQUE_HEX = /^[0-9a-f]{64}$/u;

/**
 * A vendor's account number as it leaves connect: SHA-256 of a fixed prefix and the number, as
 * hex. The same number always gives the same id, so a worker can still tell two people apart.
 */
export const opaqueId = (id: string): string =>
  createHash("sha256").update(`${OPAQUE_PREFIX}${id}`).digest("hex");

/** The OAuth client id Amazon derives from a device's serial and type, as hex. */
export const deviceClientId = (serial: string, type: string): string =>
  Buffer.from(`${serial}#${type}`).toString("hex");

/** The facts of the device an Amazon device sign-in registered as, as its grant keeps them. */
export type DeviceFacts = NonNullable<Grant["device"]>;

/** What of an account's grant says which device it is: the facts and the client id. */
export type DurableDevice = Pick<Grant, "client_id" | "device">;

/**
 * Reads what an account's grant keeps of its device from the token store itself, never from what
 * this process remembers or has yet to write: a record is rewritten only once the store holds it.
 */
export class DeviceGrants extends Context.Service<
  DeviceGrants,
  {
    readonly durable: (
      service: string,
      account: string
    ) => Effect.Effect<Option.Option<DurableDevice>, ServiceUnavailable>;
  }
>()("connect/DeviceGrants") {}

interface Identity {
  readonly id: string;
  readonly name: string;
}

/** An Amazon device account's name when the person gave it none. */
const AMAZON_ACCOUNT_NAME = "Amazon account";

/** What of a record says what the person called the account. */
interface Labelled {
  readonly account: string;
  readonly named?: boolean;
  readonly title?: string;
}

/**
 * The name an Amazon device account is stored and shown with: the one the person gave it (its
 * title, or its label, once `named`), else AMAZON_ACCOUNT_NAME. Never anything Amazon said: there is no name of
 * Amazon's to filter, so none can slip through. Answers work it out from the record every time
 * and never read the stored name, which a rename leaves behind and a connect from before may
 * write back with Amazon's.
 */
export const amazonName = (record: Labelled): string =>
  record.title ?? (isNamed(record) ? record.account : AMAZON_ACCOUNT_NAME);

/** What a stored record says of whose it is. */
interface Owned {
  readonly identity: Identity;
  readonly identity_hashed?: true;
}

/**
 * Whether a record holds the opaque id: marked `identity_hashed`, and its id shaped as opaqueId
 * writes it. The mark decides; the shape only keeps a marked record holding anything else (an id
 * the mark was put beside by hand, or by a bug) from passing as hashed.
 */
export const holdsOpaque = (record: Owned): boolean =>
  record.identity_hashed === true && OPAQUE_HEX.test(record.identity.id);

/**
 * Which records are `person`'s, `person` being the id the service gave. Only for an Amazon device
 * sign-in (`hashes`) may a record hold its opaque id: one that holds it (holdsOpaque) is compared
 * with the person's opaque id alone, and any other with the id itself or, written back by a
 * connect from before the mark, the opaque id without its mark. That compares with the person's
 * own hash, never judges an id by its shape alone. The opaque id is worked out once, and only when
 * a record needs it. Every other sign-in compares the id itself and nothing else.
 */
export const personMatcher = (person: string, hashes: boolean) => {
  let opaque: string | undefined;
  const hashed = () => {
    opaque ??= opaqueId(person);
    return opaque;
  };
  if (!hashes) {
    return (record: Owned): boolean => record.identity.id === person;
  }
  return (record: Owned): boolean =>
    holdsOpaque(record)
      ? record.identity.id === hashed()
      : record.identity.id === person || record.identity.id === hashed();
};

/** What a record of an Amazon device sign-in keeps that this rewrite touches. */
interface DeviceRecord extends Owned {
  readonly client_id?: string;
}

/**
 * Whether a record may still hold a customer id or a device: one that does not hold the opaque id
 * (holdsOpaque). Whether it is an Amazon device account's at all is its suite's to say.
 */
export const awaitsHashing = (record: DeviceRecord): boolean =>
  !holdsOpaque(record);

/** The customer a grant keeps, with its opaque id, worked out once. */
export interface Customer {
  readonly id: string;
  readonly opaque: string;
}

/** Why a grant gives no customer to rewrite a record for. */
export type NoCustomer = "no_device" | "no_client";

/**
 * The customer of a grant that keeps the whole device: the customer id, the serial and the type,
 * and the client id renewal reads from it, which must be the one those facts make. Without the
 * client id the record's is the only one left, so the record stays as it is.
 */
export const customerOf = (
  grant: DurableDevice
): { readonly customer: Customer } | { readonly missing: NoCustomer } => {
  const { device } = grant;
  if (
    device === undefined ||
    device.customer_id === "" ||
    device.serial === "" ||
    device.type === ""
  ) {
    return { missing: "no_device" };
  }
  const clientId = deviceClientId(device.serial, device.type);
  if (grant.client_id !== clientId) {
    return { missing: "no_client" };
  }
  return {
    customer: { id: device.customer_id, opaque: opaqueId(device.customer_id) },
  };
};

/**
 * Whether a record's own `client_id` names the device its grant keeps: the hex of the grant's
 * serial and type, `serial#type`, as an Amazon device sign-in from before wrote it. With no
 * description of its suite registered, this is what makes a record an Amazon device one: a grant
 * keeping a device says nothing of the record beside it, which any worker on the engine may have
 * written.
 */
export const namesDevice = (
  clientId: string | undefined,
  grant: DurableDevice
): boolean => {
  const { device } = grant;
  return (
    clientId !== undefined &&
    device !== undefined &&
    device.serial !== "" &&
    device.type !== "" &&
    clientId === deviceClientId(device.serial, device.type)
  );
};

/**
 * The record with the customer id and the device moved out, for the grant's `customer`: the opaque
 * id in its identity, marked, the name the person gave the account or AMAZON_ACCOUNT_NAME in place
 * of whatever it held, and no `client_id`. The record must name that customer: by the customer id
 * itself, or, once a connect from before this rewrite wrote a hashed record back without its mark,
 * by its opaque id. None for another customer: the record stays as it is.
 */
export const hashedRecord = <R extends DeviceRecord & Labelled>(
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
        identity: { id: customer.opaque, name: amazonName(record) },
        identity_hashed: true,
      })
    : Option.none();
