/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Send-as addresses and their S/MIME certificates, in Google's field names. Creating, deleting and
// verifying a send-as address is allowed only to a service account with domain-wide authority,
// so a person adds one in Gmail's settings; reading, changing and certificates are here.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { NotOffered } from "./not-offered.ts";
import { service } from "./service.ts";
import { AddressInPath, KeyInPath } from "./thin.ts";

const { account, Failure } = service;
const opt = Schema.optionalKey;

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs#SendAs
export const SendAs = Schema.Struct({
  displayName: opt(Schema.String),
  isDefault: opt(Schema.Boolean),
  isPrimary: opt(Schema.Boolean),
  replyToAddress: opt(Schema.String),
  sendAsEmail: Schema.String,
  signature: opt(Schema.String),
  treatAsAlias: opt(Schema.Boolean),
  verificationStatus: opt(Schema.String),
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs.smimeInfo#SmimeInfo
// The key and its password go in, never out.
export const SmimeInfo = Schema.Struct({
  expiration: opt(
    Schema.String.annotate({ description: "Milliseconds since 1970, as text." })
  ),
  id: opt(Schema.String),
  isDefault: opt(Schema.Boolean),
  issuerCn: opt(Schema.String),
  pem: opt(Schema.String.annotate({ description: "The certificate chain." })),
});

const alias = { account, sendAsEmail: AddressInPath };
const certificate = { ...alias, id: KeyInPath };

export const listSendAs = defineFunction({
  ...reads,
  description:
    "Lists the addresses a Gmail account sends as: its own and its aliases, each with whether it is verified and the default.",
  error: Failure,
  id: "gmail::send-as::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ sendAs: Schema.Array(SendAs) }),
});

export const getSendAs = defineFunction({
  ...reads,
  description: "Reads one send-as address of a Gmail account.",
  error: Failure,
  id: "gmail::send-as::get",
  input: Schema.Struct(alias),
  output: SendAs,
});

export const updateSendAs = defineFunction({
  ...writes,
  description:
    "Changes the account's own address in Gmail's send-as settings: its name, reply-to address, signature (HTML), whether it is the default. Only the fields given change. Google lets only an administrator's service account change other send-as addresses: for those it refuses with NotOffered.",
  error: Schema.Union([Failure, NotOffered]),
  id: "gmail::send-as::update",
  input: Schema.Struct({
    ...alias,
    displayName: opt(Schema.String),
    isDefault: opt(
      Schema.Literal(true).annotate({
        description:
          "Make it the default; the previous default stops being one.",
      })
    ),
    replyToAddress: opt(Schema.String),
    signature: opt(Schema.String),
    treatAsAlias: opt(Schema.Boolean),
  }),
  output: SendAs,
});

export const listSmime = defineFunction({
  ...reads,
  description: "Lists the S/MIME certificates of one send-as address.",
  error: Failure,
  id: "gmail::send-as::smime::list",
  input: Schema.Struct(alias),
  output: Schema.Struct({ smimeInfo: Schema.Array(SmimeInfo) }),
});

export const getSmime = defineFunction({
  ...reads,
  description: "Reads one S/MIME certificate of a send-as address.",
  error: Failure,
  id: "gmail::send-as::smime::get",
  input: Schema.Struct(certificate),
  output: SmimeInfo,
});

export const insertSmime = defineFunction({
  ...writes,
  description:
    "Adds an S/MIME certificate with its private key to a send-as address, so Gmail can sign and decrypt with it. The .p12 file, and its password if it has one, are what the person gives on connect's Accounts page under the account; connect puts them in the upload and forgets them after it. Until they are given it fails with RequestRefused saying so.",
  error: Failure,
  id: "gmail::send-as::smime::insert",
  input: Schema.Struct({
    ...alias,
    key_has_password: opt(
      Schema.Boolean.annotate({
        description:
          "The .p12 file has a password, which the person gave too; false unless given.",
      })
    ),
  }),
  output: SmimeInfo,
});

export const deleteSmime = defineFunction({
  ...writes,
  description: "Removes an S/MIME certificate from a send-as address.",
  error: Failure,
  id: "gmail::send-as::smime::delete",
  input: Schema.Struct(certificate),
  output: Schema.Struct({ id: Schema.String }),
});

export const setDefaultSmime = defineFunction({
  ...writes,
  description: "Makes an S/MIME certificate the one a send-as address uses.",
  error: Failure,
  id: "gmail::send-as::smime::set-default",
  input: Schema.Struct(certificate),
  output: Schema.Struct({ id: Schema.String }),
});
