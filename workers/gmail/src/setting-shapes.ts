// Gmail's settings as Google names their fields.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings
import { Schema } from "effect";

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
  maxFolderSize: opt(
    Schema.Int.annotate({
      description: "0 for any size, or 1000, 2000, 5000 or 10000 mails.",
    })
  ),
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
