// Client-side encryption identities and key pairs as Google gives them.
import { Schema } from "effect";

const opt = Schema.optionalKey;

export const KeyPairs = {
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

export const hardwareKeyMetadata = opt(
  Schema.Struct({ description: opt(Schema.String) })
);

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
