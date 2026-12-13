/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Gmail client-side encryption: the identities that send encrypted mail and their key pairs, in
// Google's field names. A person manages their own with their own sign-in where their Workspace
// has client-side encryption on; an administrator managing others' needs a service account.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.cse.identities
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.cse.keypairs
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { service } from "./service.ts";
import { AddressInPath, KeyInPath } from "./thin.ts";

const { account, Failure } = service;
const opt = Schema.optionalKey;

const KeyPairs = {
  primaryKeyPairId: opt(
    Schema.String.annotate({
      description: "One key pair that both signs and encrypts.",
    })
  ),
  signAndEncryptKeyPairs: opt(
    Schema.Struct({
      encryptionKeyPairId: Schema.String,
      signingKeyPairId: Schema.String,
    }).annotate({ description: "Separate key pairs to sign and to encrypt." })
  ),
};

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.cse.identities#CseIdentity
export const CseIdentity = Schema.Struct({
  ...KeyPairs,
  emailAddress: Schema.String,
});

const hardwareKeyMetadata = opt(
  Schema.Struct({ description: opt(Schema.String) })
);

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

// What is answered: the wrapped private key is key material, so no answer carries it. Decoding
// with this schema drops Google's kaclsData before anything else sees it.
const PrivateKeyMetadata = Schema.Struct({
  hardwareKeyMetadata,
  kaclsKeyMetadata: opt(Schema.Struct({ kaclsUri: opt(Schema.String) })),
  privateKeyMetadataId: opt(Schema.String),
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.cse.keypairs#CseKeyPair
export const CseKeyPair = Schema.Struct({
  disableTime: opt(Schema.String),
  enablementState: opt(Schema.String),
  keyPairId: opt(Schema.String),
  pem: opt(Schema.String),
  privateKeyMetadata: opt(Schema.Array(PrivateKeyMetadata)),
  subjectEmailAddresses: opt(Schema.Array(Schema.String)),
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

export const createCseIdentity = defineFunction({
  ...writes,
  description:
    "Lets an address of a Gmail account send client-side encrypted mail with a key pair already uploaded.",
  error: Failure,
  id: "gmail::cse::identities::create",
  input: Schema.Struct({ ...KeyPairs, account, emailAddress: AddressInPath }),
  output: CseIdentity,
});

export const updateCseIdentity = defineFunction({
  ...writes,
  description: "Points a client-side encryption identity at other key pairs.",
  error: Failure,
  id: "gmail::cse::identities::update",
  input: Schema.Struct({ ...KeyPairs, account, emailAddress: AddressInPath }),
  output: CseIdentity,
});

export const deleteCseIdentity = defineFunction({
  ...writes,
  description:
    "Removes a client-side encryption identity: the address can no longer send encrypted mail. Its key pairs stay.",
  error: Failure,
  id: "gmail::cse::identities::delete",
  input: Schema.Struct({ account, emailAddress: AddressInPath }),
  output: Schema.Struct({ emailAddress: Schema.String }),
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
  error: Failure,
  id: "gmail::cse::keypairs::create",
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
    error: Failure,
    id: `gmail::cse::keypairs::${verb}`,
    input: Schema.Struct(keyPair),
    output: CseKeyPair,
  });

export const enableCseKeyPair = state(
  "enable",
  "Turns a client-side encryption key pair back on."
);
export const disableCseKeyPair = state(
  "disable",
  "Turns a client-side encryption key pair off: identities using it cannot sign or encrypt until it is turned on again."
);
export const obliterateCseKeyPair = defineFunction({
  ...writes,
  description:
    "Deletes a client-side encryption key pair for good, after it has been off for 30 days. Mail encrypted with it can no longer be read. It cannot be undone.",
  error: Failure,
  id: "gmail::cse::keypairs::obliterate",
  input: Schema.Struct(keyPair),
  output: Schema.Struct({ keyPairId: Schema.String }),
});
