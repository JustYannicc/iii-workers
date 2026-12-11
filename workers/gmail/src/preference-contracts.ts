/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Gmail's settings a person may read and change with their own sign-in: IMAP, POP, language,
// the vacation responder, and reading auto-forwarding and forwarding addresses. Fields keep
// Google's names. Changing auto-forwarding and adding or removing forwarding addresses is allowed
// only to a service account with domain-wide authority, so it is not here.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { service } from "./service.ts";
import { AddressInPath } from "./thin.ts";

const { account, Failure } = service;
const opt = Schema.optionalKey;

const Disposition = Schema.Literals([
  "dispositionUnspecified",
  "leaveInInbox",
  "archive",
  "trash",
  "markRead",
]).annotate({
  description: "What happens to a message once it was forwarded or fetched.",
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/AutoForwarding
export const AutoForwarding = Schema.Struct({
  disposition: opt(Disposition),
  emailAddress: opt(Schema.String),
  enabled: opt(Schema.Boolean),
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/ImapSettings
export const Imap = Schema.Struct({
  autoExpunge: opt(Schema.Boolean),
  enabled: opt(Schema.Boolean),
  expungeBehavior: opt(
    Schema.Literals([
      "expungeBehaviorUnspecified",
      "archive",
      "trash",
      "deleteForever",
    ])
  ),
  maxFolderSize: opt(Schema.Int),
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/PopSettings
export const Pop = Schema.Struct({
  accessWindow: opt(
    Schema.Literals([
      "accessWindowUnspecified",
      "disabled",
      "fromNowOn",
      "allMail",
    ])
  ),
  disposition: opt(Disposition),
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/LanguageSettings
export const Language = Schema.Struct({
  displayLanguage: opt(
    Schema.String.annotate({ description: "An RFC 3066 tag, such as en-GB." })
  ),
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/VacationSettings
export const Vacation = Schema.Struct({
  enableAutoReply: opt(Schema.Boolean),
  endTime: opt(
    Schema.String.annotate({ description: "Milliseconds since 1970, as text." })
  ),
  responseBodyHtml: opt(Schema.String),
  responseBodyPlainText: opt(Schema.String),
  responseSubject: opt(Schema.String),
  restrictToContacts: opt(Schema.Boolean),
  restrictToDomain: opt(Schema.Boolean),
  startTime: opt(
    Schema.String.annotate({ description: "Milliseconds since 1970, as text." })
  ),
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.forwardingAddresses#ForwardingAddress
export const ForwardingAddress = Schema.Struct({
  forwardingEmail: Schema.String,
  verificationStatus: opt(Schema.String),
});

export const getAutoForwarding = defineFunction({
  ...reads,
  description:
    "Reads whether a Gmail account forwards all its mail, and where. Changing it is allowed only to a domain administrator's service account; a person changes it in Gmail.",
  error: Failure,
  id: "gmail::settings::auto-forwarding::get",
  input: Schema.Struct({ account }),
  output: AutoForwarding,
});

export const getImap = defineFunction({
  ...reads,
  description: "Reads the IMAP settings of a Gmail account.",
  error: Failure,
  id: "gmail::settings::imap::get",
  input: Schema.Struct({ account }),
  output: Imap,
});

export const getPop = defineFunction({
  ...reads,
  description: "Reads the POP settings of a Gmail account.",
  error: Failure,
  id: "gmail::settings::pop::get",
  input: Schema.Struct({ account }),
  output: Pop,
});

export const getLanguage = defineFunction({
  ...reads,
  description: "Reads the display language of a Gmail account.",
  error: Failure,
  id: "gmail::settings::language::get",
  input: Schema.Struct({ account }),
  output: Language,
});

export const getVacation = defineFunction({
  ...reads,
  description: "Reads the vacation responder (auto-reply) of a Gmail account.",
  error: Failure,
  id: "gmail::settings::vacation::get",
  input: Schema.Struct({ account }),
  output: Vacation,
});

export const updateImap = defineFunction({
  ...writes,
  description:
    "Changes the IMAP settings of a Gmail account. The fields given replace the current ones, as Gmail's update does: read them first and send the whole set.",
  error: Failure,
  id: "gmail::settings::imap::update",
  input: Schema.Struct({ ...Imap.fields, account }),
  output: Imap,
});

export const updatePop = defineFunction({
  ...writes,
  description:
    "Changes the POP settings of a Gmail account. The fields given replace the current ones, as Gmail's update does: read them first and send the whole set.",
  error: Failure,
  id: "gmail::settings::pop::update",
  input: Schema.Struct({ ...Pop.fields, account }),
  output: Pop,
});

export const updateLanguage = defineFunction({
  ...writes,
  description:
    "Changes the display language of a Gmail account. The fields given replace the current ones, as Gmail's update does: read them first and send the whole set.",
  error: Failure,
  id: "gmail::settings::language::update",
  input: Schema.Struct({ ...Language.fields, account }),
  output: Language,
});

export const updateVacation = defineFunction({
  ...writes,
  description:
    "Changes the vacation responder (auto-reply), such as turning it on with a subject, text and an end time of a Gmail account. The fields given replace the current ones, as Gmail's update does: read them first and send the whole set.",
  error: Failure,
  id: "gmail::settings::vacation::update",
  input: Schema.Struct({ ...Vacation.fields, account }),
  output: Vacation,
});

export const listForwardingAddresses = defineFunction({
  ...reads,
  description:
    "Lists the addresses a Gmail account may forward to, each with whether it was verified.",
  error: Failure,
  id: "gmail::settings::forwarding-addresses::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    forwardingAddresses: Schema.Array(ForwardingAddress),
  }),
});

export const getForwardingAddress = defineFunction({
  ...reads,
  description: "Reads one forwarding address of a Gmail account.",
  error: Failure,
  id: "gmail::settings::forwarding-addresses::get",
  input: Schema.Struct({ account, forwardingEmail: AddressInPath }),
  output: ForwardingAddress,
});
