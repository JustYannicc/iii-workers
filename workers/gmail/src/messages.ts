// The handlers: each is one request through connect, decoded with what Gmail answers and shaped
// into the function's output.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { getMessage, Label, listLabels, listMessages } from "./contracts.ts";
import { service } from "./service.ts";

const ME = "/gmail/v1/users/me";

const Header = Schema.Struct({ name: Schema.String, value: Schema.String });

// The parts of Gmail's answers this worker reads; the rest is dropped.
const MessageList = Schema.Struct({
  messages: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, threadId: Schema.String }))
  ),
  nextPageToken: Schema.optionalKey(Schema.String),
});
const GmailMessage = Schema.Struct({
  id: Schema.String,
  internalDate: Schema.String,
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  payload: Schema.optionalKey(
    Schema.Struct({ headers: Schema.optionalKey(Schema.Array(Header)) })
  ),
  snippet: Schema.optionalKey(Schema.String),
  threadId: Schema.String,
});

/** The value of a header by name, as Gmail spells names in any case. */
export const header = (
  headers: readonly (typeof Header.Type)[],
  name: string
): string | null =>
  headers.find((each) => each.name.toLowerCase() === name.toLowerCase())
    ?.value ?? null;

export const listMessagesLive = implement(listMessages, (input) =>
  service
    .send({
      account: input.account,
      method: "GET",
      path: `${ME}/messages`,
      query: {
        labelIds: input.label_id,
        maxResults: input.limit ?? 20,
        pageToken: input.page_token,
        q: input.query,
      },
    })
    .pipe(
      service.as(MessageList),
      Effect.map((list) => ({
        messages: (list.messages ?? []).map((message) => ({
          id: message.id,
          thread_id: message.threadId,
        })),
        next_page_token: list.nextPageToken ?? null,
      }))
    )
);

export const getMessageLive = implement(getMessage, ({ account, id }) =>
  service
    .send({
      account,
      method: "GET",
      path: `${ME}/messages/${encodeURIComponent(id)}`,
      query: { format: "metadata" },
    })
    .pipe(
      service.as(GmailMessage),
      Effect.map((message) => {
        const headers = message.payload?.headers ?? [];
        return {
          date: header(headers, "Date"),
          from: header(headers, "From"),
          id: message.id,
          label_ids: message.labelIds ?? [],
          received_at: new Date(Number(message.internalDate)).toISOString(),
          snippet: message.snippet ?? "",
          subject: header(headers, "Subject"),
          thread_id: message.threadId,
          to: header(headers, "To"),
        };
      })
    )
);

export const listLabelsLive = implement(listLabels, ({ account }) =>
  service
    .send({ account, method: "GET", path: `${ME}/labels` })
    .pipe(service.as(Schema.Struct({ labels: Schema.Array(Label) })))
);
