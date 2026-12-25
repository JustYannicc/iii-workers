/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The parts of Gmail's answers this worker reads, as Google documents them; the rest is dropped.
// Reference: https://developers.google.com/workspace/gmail/api/reference/rest
import { Schema } from "effect";

/** How many requests one call sends to one account at once, where it sends several. */
export const AT_ONCE = 5;

/** Every path starts here: the signed-in account's own mailbox. */
export const ME = "/gmail/v1/users/me";

export const Header = Schema.Struct({
  name: Schema.String,
  value: Schema.String,
});
export type Header = typeof Header.Type;

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages.attachments#MessagePartBody
export const PartBody = Schema.Struct({
  attachmentId: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(
    Schema.String.annotate({ description: "base64url, as Gmail sends it." })
  ),
  size: Schema.optionalKey(Schema.Int),
});
export type PartBody = typeof PartBody.Type;

/** One part of a message, with the parts inside it. */
export interface Part {
  readonly partId?: string;
  readonly mimeType?: string;
  readonly filename?: string;
  readonly headers?: readonly Header[];
  readonly body?: PartBody;
  readonly parts?: readonly Part[];
}

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages#MessagePart
export const Part = Schema.Struct({
  body: Schema.optionalKey(PartBody),
  filename: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(Schema.Array(Header)),
  mimeType: Schema.optionalKey(Schema.String),
  partId: Schema.optionalKey(Schema.String),
  parts: Schema.optionalKey(
    Schema.Array(Schema.suspend((): Schema.Codec<Part> => Part))
  ),
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages#Message
export const Message = Schema.Struct({
  id: Schema.String,
  internalDate: Schema.optionalKey(Schema.String),
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  payload: Schema.optionalKey(Part),
  snippet: Schema.optionalKey(Schema.String),
  threadId: Schema.String,
});
export type Message = typeof Message.Type;

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list#response-body
export const MessageList = Schema.Struct({
  messages: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, threadId: Schema.String }))
  ),
  nextPageToken: Schema.optionalKey(Schema.String),
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads#Thread
export const Thread = Schema.Struct({
  id: Schema.String,
  messages: Schema.optionalKey(Schema.Array(Message)),
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels#Label
export const Label = Schema.Struct({
  id: Schema.String,
  messagesTotal: Schema.optionalKey(Schema.Int),
  messagesUnread: Schema.optionalKey(Schema.Int),
  name: Schema.String,
  type: Schema.optionalKey(Schema.Literals(["system", "user"])),
});
export type Label = typeof Label.Type;

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels/list#response-body
export const LabelList = Schema.Struct({
  labels: Schema.optionalKey(Schema.Array(Label)),
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs#SendAs
export const SendAsList = Schema.Struct({
  sendAs: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        displayName: Schema.optionalKey(Schema.String),
        isDefault: Schema.optionalKey(Schema.Boolean),
        isPrimary: Schema.optionalKey(Schema.Boolean),
        sendAsEmail: Schema.String,
        verificationStatus: Schema.optionalKey(Schema.String),
      })
    )
  ),
});
export type SendAs = NonNullable<typeof SendAsList.Type.sendAs>[number];

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts#Draft
export const Draft = Schema.Struct({ id: Schema.String, message: Message });

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/list#response-body
export const DraftList = Schema.Struct({
  drafts: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        message: Schema.Struct({ id: Schema.String, threadId: Schema.String }),
      })
    )
  ),
  nextPageToken: Schema.optionalKey(Schema.String),
});

/** Every value of a header, which a mail that breaks the rules has more than once. */
export const everyHeader = (headers: readonly Header[], name: string) =>
  headers.flatMap((each) =>
    each.name.toLowerCase() === name.toLowerCase() ? [each.value] : []
  );

/** All a mail says under a header of people, as one text. */
export const peopleHeader = (
  headers: readonly Header[],
  name: string
): string | null => everyHeader(headers, name).join(", ") || null;

/** The value of a header by name, as Gmail spells names in any case. */
export const header = (
  headers: readonly Header[],
  name: string
): string | null =>
  headers.find((each) => each.name.toLowerCase() === name.toLowerCase())
    ?.value ?? null;
