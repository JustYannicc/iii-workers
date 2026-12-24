// A key a person put in the vault themselves: an API Credential or a Password item this worker did
// not make. What a listing says of one, and the one field that holds the key. A website login is
// never one (logins.ts has those), and any other field is dropped as it is read.
import { getDomain } from "tldts";

import { TAG } from "./item.ts";

/** What a listing says of such an item: no field of it. */
export interface KeyOverview {
  readonly id: string;
  readonly tags: readonly string[];
  readonly title: string;
  /** As the item holds them: addresses, or bare hosts. */
  readonly websites: readonly string[];
}

/** The item opened: its key, when it has one. An API Credential's hostname is among its websites. */
export interface OpenedKey extends KeyOverview {
  readonly value: string | undefined;
}

/** The kinds of item that hold a key, and the id of the built-in field each keeps it in. */
export type KeyKind = "api_credential" | "password";

const FIELD_OF: Readonly<Record<KeyKind, string>> = {
  api_credential: "credential",
  password: "password",
};

/** The built-in field of an API Credential that says where it is used. */
const HOSTNAME = "hostname";

interface Field {
  readonly id?: string | undefined;
  readonly value?: string | undefined;
}

const present = (value: string | undefined) =>
  value === undefined || value.trim() === "" ? undefined : value;

const valueOf = (fields: readonly Field[], id: string) =>
  present(fields.find((field) => field.id === id)?.value);

/** The field, when it holds a public address: people also write `production` or `n/a` there. */
const hostIn = (written: string | undefined) =>
  written !== undefined && getDomain(written.trim()) !== null
    ? written.trim()
    : undefined;

export const openedKey = (
  kind: KeyKind,
  overview: KeyOverview,
  fields: readonly Field[]
): OpenedKey => {
  const hostname =
    kind === "api_credential" ? hostIn(valueOf(fields, HOSTNAME)) : undefined;
  return {
    ...overview,
    value: valueOf(fields, FIELD_OF[kind]),
    websites:
      hostname === undefined
        ? overview.websites
        : [...overview.websites, hostname],
  };
};

/** Whether the person made it: what this worker keeps for `secrets` is found by nobody. */
export const isPersons = ({ tags }: Pick<KeyOverview, "tags">) =>
  !tags.includes(TAG);
