/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Gmail through Google's own tools (its MCP server), for the two functions that have both ways.
// Which way a function goes is the kit's to say (`byRoute`): the API everywhere, for now.
// https://developers.google.com/workspace/gmail/api/reference/mcp
import { defineTools } from "connect/tools";
import { Effect, Schema } from "effect";

import type { Message } from "./contracts.ts";
import { service, TOOL_MARKS } from "./service.ts";

const tools = defineTools(service.service, TOOL_MARKS);
export { tools as gmailTools };

const Name = Schema.Struct({
  displayName: Schema.optionalKey(Schema.String),
  emailAddress: Schema.optionalKey(Schema.String),
});

const Addresses = Schema.optionalKey(Schema.Array(Schema.String));

/** A message as Google's tools give it: every field is left out where it is empty. */
const ToolMessage = Schema.Struct({
  addressDisplayNames: Schema.optionalKey(Schema.Array(Name)),
  date: Schema.optionalKey(Schema.String),
  id: Schema.String,
  internalDate: Schema.optionalKey(Schema.String),
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  sender: Schema.optionalKey(Schema.String),
  snippet: Schema.optionalKey(Schema.String),
  subject: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
  toRecipients: Addresses,
});
type ToolMessage = typeof ToolMessage.Type;

const Threads = Schema.Struct({
  nextPageToken: Schema.optionalKey(Schema.String),
  threads: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        messages: Schema.optionalKey(Schema.Array(ToolMessage)),
      })
    )
  ),
});

const Sent = Schema.Struct({
  id: Schema.String,
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  threadId: Schema.String,
});

/** What a header writes in quotes: a name with anything but letters, digits, spaces and a few marks. */
const PLAIN_NAME = /^[\p{L}\p{N} .'_-]+$/u;

/** An address with its name as a message's header writes it. */
const written =
  ({ addressDisplayNames: names = [] }: ToolMessage) =>
  (address: string): string => {
    const name = names.find(
      ({ emailAddress }) => emailAddress === address
    )?.displayName;
    if (name === undefined || name === "") {
      return address;
    }
    return `${PLAIN_NAME.test(name) ? name : JSON.stringify(name)} <${address}>`;
  };

const receivedAt = ({ date, internalDate }: ToolMessage): string => {
  const at = new Date(
    internalDate === undefined ? (date ?? 0) : Number(internalDate)
  );
  return Number.isNaN(at.getTime())
    ? new Date(0).toISOString()
    : at.toISOString();
};

const summaryOf = (threadId: string, message: ToolMessage): Message => {
  const { sender, toRecipients = [] } = message;
  const said = written(message);
  return {
    date: message.date ?? null,
    from: sender === undefined ? null : said(sender),
    id: message.id,
    label_ids: message.labelIds ?? [],
    received_at: receivedAt(message),
    snippet: message.snippet ?? "",
    subject: message.subject ?? null,
    thread_id: message.threadId ?? threadId,
    to: toRecipients.length === 0 ? null : toRecipients.map(said).join(", "),
  };
};

/** The most conversations one call answers. */
const PAGE = 50;
/** Google may answer an empty page with more behind it; each page counts as ten of the day's calls. */
const MOST_PAGES = 4;

/**
 * The messages a search finds in one account, newest first. Google searches conversations and
 * answers up to five messages of each, so a message beside the one that matched can be among them.
 */
export const searchByTools = (
  account: string | undefined,
  query: string,
  limit: number
) =>
  Effect.gen(function* searchThreads() {
    const found: Message[] = [];
    let pageToken = "";
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const asked = {
        pageSize: Math.min(limit - found.length, PAGE),
        query,
        view: "THREAD_VIEW_MINIMAL",
      };
      const { nextPageToken = "", threads = [] } = yield* tools
        .callTool("search_threads", {
          account,
          arguments: pageToken === "" ? asked : { ...asked, pageToken },
        })
        .pipe(
          Effect.map(({ structured }) => structured),
          service.as(Threads)
        );
      found.push(
        ...threads.flatMap(({ id, messages = [] }) =>
          messages.map((message) => summaryOf(id, message))
        )
      );
      pageToken = nextPageToken;
      if (found.length >= limit || pageToken === "") {
        break;
      }
    }
    return found
      .toSorted((a, b) => b.received_at.localeCompare(a.received_at))
      .slice(0, limit);
  });

/** Sends a draft as it is. */
export const sendDraftByTools = (account: string | undefined, id: string) =>
  tools.callTool("send_message", { account, arguments: { draftId: id } }).pipe(
    Effect.map(({ structured }) => structured),
    service.as(Sent)
  );
