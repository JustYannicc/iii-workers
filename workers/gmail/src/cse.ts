// Client-side encryption identities and key pairs: each one Gmail method.
import { Schema } from "effect";

import {
  createCseIdentity,
  createCseKeyPair,
  CseIdentity,
  CseKeyPair,
  deleteCseIdentity,
  disableCseKeyPair,
  enableCseKeyPair,
  getCseIdentity,
  getCseKeyPair,
  listCseIdentities,
  listCseKeyPairs,
  obliterateCseKeyPair,
  updateCseIdentity,
} from "./cse-contracts.ts";
import { ME } from "./google.ts";
import { asIs, thin } from "./thin.ts";

const IDENTITIES = `${ME}/settings/cse/identities`;
const KEYPAIRS = `${ME}/settings/cse/keypairs`;

const page = ({
  pageSize,
  pageToken,
}: {
  pageSize?: number;
  pageToken?: string;
}) => ({
  pageSize,
  pageToken,
});

const action = (verb: string) =>
  thin(
    verb === "enable" ? enableCseKeyPair : disableCseKeyPair,
    ({ keyPairId }) => ({
      method: "POST",
      params: { keyPairId, verb },
      path: `${KEYPAIRS}/{keyPairId}:{verb}`,
    }),
    CseKeyPair,
    asIs
  );

export const cseFunctions = [
  thin(
    listCseIdentities,
    (input) => ({ method: "GET", path: IDENTITIES, query: page(input) }),
    Schema.Struct({
      cseIdentities: Schema.optionalKey(Schema.Array(CseIdentity)),
      nextPageToken: Schema.optionalKey(Schema.String),
    }),
    (list) => ({ ...list, cseIdentities: list.cseIdentities ?? [] })
  ),
  thin(
    getCseIdentity,
    ({ emailAddress }) => ({
      method: "GET",
      params: { emailAddress },
      path: `${IDENTITIES}/{emailAddress}`,
    }),
    CseIdentity,
    asIs
  ),
  thin(
    createCseIdentity,
    ({ account: _, ...body }) => ({ body, method: "POST", path: IDENTITIES }),
    CseIdentity,
    asIs
  ),
  thin(
    updateCseIdentity,
    ({ account: _, ...body }) => ({
      body,
      method: "PATCH",
      params: { emailAddress: body.emailAddress },
      path: `${IDENTITIES}/{emailAddress}`,
    }),
    CseIdentity,
    asIs
  ),
  thin(
    deleteCseIdentity,
    ({ emailAddress }) => ({
      method: "DELETE",
      params: { emailAddress },
      path: `${IDENTITIES}/{emailAddress}`,
    }),
    Schema.Unknown,
    (_, { emailAddress }) => ({ emailAddress })
  ),
  thin(
    listCseKeyPairs,
    (input) => ({ method: "GET", path: KEYPAIRS, query: page(input) }),
    Schema.Struct({
      cseKeyPairs: Schema.optionalKey(Schema.Array(CseKeyPair)),
      nextPageToken: Schema.optionalKey(Schema.String),
    }),
    (list) => ({ ...list, cseKeyPairs: list.cseKeyPairs ?? [] })
  ),
  thin(
    getCseKeyPair,
    ({ keyPairId }) => ({
      method: "GET",
      params: { keyPairId },
      path: `${KEYPAIRS}/{keyPairId}`,
    }),
    CseKeyPair,
    asIs
  ),
  thin(
    createCseKeyPair,
    ({ account: _, ...body }) => ({ body, method: "POST", path: KEYPAIRS }),
    CseKeyPair,
    asIs
  ),
  action("enable"),
  action("disable"),
  thin(
    obliterateCseKeyPair,
    ({ keyPairId }) => ({
      method: "POST",
      params: { keyPairId },
      path: `${KEYPAIRS}/{keyPairId}:obliterate`,
    }),
    Schema.Unknown,
    (_, { keyPairId }) => ({ keyPairId })
  ),
] as const;
