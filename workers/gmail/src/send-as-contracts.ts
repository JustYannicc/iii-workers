/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Send-as addresses and their S/MIME certificates, in Google's field names. Creating, deleting and
// verifying a send-as address is allowed only to a service account with domain-wide authority,
// so a person adds one in Gmail's settings; reading, changing and certificates are here.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import {
  LOOK_FIRST,
  ASKS,
  SendFailure,
  showsWhole,
  WriteFailure,
} from "./asks.ts";
import { NotOffered } from "./not-offered.ts";
import { service } from "./service.ts";
import { sendAsLine } from "./setting-lines.ts";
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

const UPDATE = { id: "gmail::send-as::update" };
const UpdateInput = Schema.Struct({
  ...alias,
  displayName: opt(Schema.String),
  isDefault: opt(
    Schema.Literal(true).annotate({
      description: "Make it the default; the previous default stops being one.",
    })
  ),
  replyToAddress: opt(Schema.String),
  signature: opt(Schema.String),
  treatAsAlias: opt(
    Schema.Boolean.annotate({
      description:
        "Google heeds it only for an added address, never for the account's own.",
    })
  ),
});
export const updateSendAs = defineFunction({
  ...writes,
  ...UPDATE,
  approvalDescribe: describeId(UPDATE),
  description: `Changes the account's own address in Gmail's send-as settings: its name, reply-to address (where other people's answers go), signature (HTML), whether it is the default, which vacation replies come from too. Google puts the signature under new mail written in Gmail itself. Where an administrator keeps people from changing their name, Google leaves it as it is without saying so. Only the fields given change; what it was comes back as before. ${ASKS} Google lets only an administrator's service account change other send-as addresses: for those it refuses with NotOffered.`,
  error: Schema.Union([SendFailure, NotOffered]),
  input: UpdateInput.check(showsWhole(sendAsLine)),
  onBehalf: "sends",
  output: Schema.Struct({
    ...SendAs.fields,
    before: SendAs,
    default_before: Schema.NullOr(Schema.String).annotate({
      description:
        "With isDefault: the address that was the default. This worker cannot make another address than the account's own the default again; the person does in Gmail.",
    }),
  }),
});
export const describeUpdateSendAs = describeContract({
  ...updateSendAs,
  input: UpdateInput,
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
    "Adds an S/MIME certificate with its private key to a send-as address, so Gmail can sign and decrypt with it. The .p12 file, and its password if it has one, are what the person gives on the Connections page under the account; connect puts them in the upload and forgets them after it. Until they are given it fails with RequestRefused saying so.",
  error: WriteFailure,
  id: "gmail::send-as::smime::insert",
  onBehalf: "nobody_else",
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
  error: WriteFailure,
  id: "gmail::send-as::smime::delete",
  input: Schema.Struct(certificate),
  output: Schema.Struct({ id: Schema.String }),
});

export const setDefaultSmime = defineFunction({
  ...writes,
  description: `Makes an S/MIME certificate the one a send-as address uses. The one it used comes back as default_before once Gmail confirms the change: make that the default to undo it. ${LOOK_FIRST}`,
  error: WriteFailure,
  id: "gmail::send-as::smime::set-default",
  input: Schema.Struct(certificate),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    default_before: Schema.NullOr(Schema.String).annotate({
      description: "The certificate's id; null when Gmail names none.",
    }),
    id: Schema.String,
  }),
});
