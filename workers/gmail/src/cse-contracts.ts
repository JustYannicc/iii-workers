// Gmail client-side encryption: the identities that send encrypted mail and their key pairs, in
// Google's field names. A person manages their own with their own sign-in where their Workspace
// has client-side encryption on; an administrator managing others' needs a service account.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.cse.identities
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.cse.keypairs
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { LOOK_FIRST, WriteFailure } from "./asks.ts";
import { CseIdentity, CseKeyPair, hardwareKeyMetadata } from "./cse-shapes.ts";
import { service } from "./service.ts";
import { AddressInPath, KeyInPath } from "./thin.ts";

const { account, Failure } = service;
const opt = Schema.optionalKey;

// What is uploaded: kaclsData is the private key as the key service wrapped it.
const PrivateKeyMetadataIn = Schema.Struct({
  hardwareKeyMetadata,
  kaclsKeyMetadata: opt(
    Schema.Struct({
      kaclsData: opt(
        Schema.String.annotate({
          description:
            "The private key as the key access control list service wrapped it.",
        })
      ),
      kaclsUri: opt(Schema.String),
    })
  ),
  privateKeyMetadataId: opt(Schema.String),
});

const Page = {
  pageSize: opt(
    Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 }))
  ),
  pageToken: opt(Schema.String),
};
const NextPage = opt(Schema.String);

export const listCseIdentities = defineFunction({
  ...reads,
  description:
    "Lists the client-side encryption identities of a Gmail account.",
  error: Failure,
  id: "gmail::cse::identities::list",
  input: Schema.Struct({ ...Page, account }),
  output: Schema.Struct({
    cseIdentities: Schema.Array(CseIdentity),
    nextPageToken: NextPage,
  }),
});

export const getCseIdentity = defineFunction({
  ...reads,
  description: "Reads one client-side encryption identity, by its address.",
  error: Failure,
  id: "gmail::cse::identities::get",
  input: Schema.Struct({ account, emailAddress: AddressInPath }),
  output: CseIdentity,
});

export const deleteCseIdentity = defineFunction({
  ...writes,
  description: `Removes a client-side encryption identity: the address can no longer send encrypted mail. Its key pairs stay. What it was comes back as before once Gmail confirms the change: gmail::cse::identities::create makes one like it, which asks the person. ${LOOK_FIRST}`,
  error: WriteFailure,
  id: "gmail::cse::identities::delete",
  keeps:
    "It hands back the address and its key pairs as before, from which gmail::cse::identities::create sets it up again; the keys stay.",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account, emailAddress: AddressInPath }),
  output: Schema.Struct({ before: CseIdentity, emailAddress: Schema.String }),
});

export const listCseKeyPairs = defineFunction({
  ...reads,
  description: "Lists the client-side encryption key pairs of a Gmail account.",
  error: Failure,
  id: "gmail::cse::keypairs::list",
  input: Schema.Struct({ ...Page, account }),
  output: Schema.Struct({
    cseKeyPairs: Schema.Array(CseKeyPair),
    nextPageToken: NextPage,
  }),
});

const keyPair = { account, keyPairId: KeyInPath };

export const getCseKeyPair = defineFunction({
  ...reads,
  description: "Reads one client-side encryption key pair.",
  error: Failure,
  id: "gmail::cse::keypairs::get",
  input: Schema.Struct(keyPair),
  output: CseKeyPair,
});

export const createCseKeyPair = defineFunction({
  ...writes,
  description:
    "Uploads a client-side encryption key pair: the public certificate chain and where its private key is kept (a key access control list service, or hardware).",
  error: WriteFailure,
  id: "gmail::cse::keypairs::create",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    pkcs7: Schema.String.annotate({
      description: "The public certificate chain, PKCS#7 in PEM.",
    }),
    privateKeyMetadata: Schema.Array(PrivateKeyMetadataIn),
  }),
  output: CseKeyPair,
});

const state = (verb: string, what: string) =>
  defineFunction({
    ...writes,
    description: what,
    error: WriteFailure,
    id: `gmail::cse::keypairs::${verb}`,
    onBehalf: "nobody_else",
    input: Schema.Struct(keyPair),
    output: CseKeyPair,
  });

export const enableCseKeyPair = state(
  "enable",
  "Turns a client-side encryption key pair back on."
);
export const disableCseKeyPair = state(
  "disable",
  "Turns a client-side encryption key pair off: until it is turned on again, identities using it cannot sign or encrypt, and mail encrypted with it cannot be read."
);
export const obliterateCseKeyPair = defineFunction({
  ...writes,
  description:
    "Deletes a client-side encryption key pair for good, after it has been off for 30 days. Mail encrypted with it can no longer be read. It cannot be undone.",
  error: WriteFailure,
  id: "gmail::cse::keypairs::obliterate",
  input: Schema.Struct(keyPair),
  output: Schema.Struct({ keyPairId: Schema.String }),
});
