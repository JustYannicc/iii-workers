/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Gmail's tools and the fields shared by a search, a message and a draft.
// https://developers.google.com/workspace/gmail/api/reference/mcp
import { ServiceUnavailable, UnexpectedAnswer } from "connect/service";
import { defineTools } from "connect/tools";
import { Effect, Schema } from "effect";

import type { Message } from "./contracts.ts";
import { LeftOutReason } from "./message-contracts.ts";
import { service, TOOL_MARKS } from "./service.ts";

const tools = defineTools(service.service, TOOL_MARKS);
export { tools as gmailTools };

export const cannot = (reason: string) =>
  new ServiceUnavailable({ reason, service: service.id });

export const unreadable = (reason: string) =>
  new UnexpectedAnswer({ reason, service: service.id });

const Name = Schema.Struct({
  displayName: Schema.optionalKey(Schema.String),
  emailAddress: Schema.optionalKey(Schema.String),
});

const Addresses = Schema.optionalKey(Schema.Array(Schema.String));

/** A message as Google's tools give it: every field is left out where it is empty. */
export const Envelope = {
  ccRecipients: Addresses,
  plaintextBody: Schema.optionalKey(Schema.String),
  date: Schema.optionalKey(Schema.String),
  id: Schema.NonEmptyString,
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  sender: Schema.optionalKey(Schema.String),
  snippet: Schema.optionalKey(Schema.String),
  subject: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
  toRecipients: Addresses,
};
export const ToolMessage = Schema.Struct({
  ...Envelope,
  addressDisplayNames: Schema.optionalKey(Schema.Array(Name)),
  internalDate: Schema.optionalKey(Schema.String),
});
type ToolMessage = typeof ToolMessage.Type;

const ListFields = Schema.Record(Schema.String, Schema.Unknown);

/** Google spells an empty list {}. A different answer must not turn into one when decoding drops unknown keys. */
export const listAnswer = <Fields extends Schema.Struct.Fields>(
  fields: Fields
) =>
  ListFields.check(
    Schema.makeFilter((answer: typeof ListFields.Type) =>
      Object.keys(answer).every((name) => Object.hasOwn(fields, name))
    )
  ).pipe(Schema.decodeTo(Schema.Struct(fields)));

export const Page = {
  nextPageToken: Schema.optionalKey(Schema.String),
  omittedContent: Schema.optionalKey(
    Schema.Struct({
      omittedReasonCounts: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            omittedCount: Schema.optionalKey(
              Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
            ),
            reason: Schema.optionalKey(Schema.String),
          })
        )
      ),
    })
  ),
};

const Threads = listAnswer({
  resultCountEstimate: Schema.optionalKey(Schema.String),
  ...Page,
  threads: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.NonEmptyString,
        messages: Schema.optionalKey(Schema.Array(ToolMessage)),
      })
    )
  ),
});

/** What a header writes in quotes: a name with anything but letters, digits, spaces and a few marks. */
const PLAIN_NAME = /^[\p{L}\p{N} .'_-]+$/u;

/** An address with its name as a message's header writes it. */
export const written =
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

export const summaryOf = (threadId: string, message: ToolMessage): Message => {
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

const isReason = Schema.is(LeftOutReason);
/** One Google adds later, or leaves out, is no kind anybody can say. */
const reasonOf = (reason: string | undefined): LeftOutReason =>
  isReason(reason) ? reason : "OMISSION_REASON_UNSPECIFIED";

/** A page can have no rows even when it has a continuation or Google withheld matches. */
export const pageOf = ({
  nextPageToken,
  omittedContent,
}: Pick<typeof Threads.Type, "nextPageToken" | "omittedContent">) => {
  const counts = omittedContent?.omittedReasonCounts ?? [];
  return {
    next_page_token: nextPageToken === "" ? null : (nextPageToken ?? null),
    ...(omittedContent !== undefined && {
      left_out:
        counts.length === 0
          ? [{ count: null, reason: reasonOf(undefined) }]
          : counts.map(({ omittedCount, reason }) => ({
              count: omittedCount ?? null,
              reason: reasonOf(reason),
            })),
    }),
  };
};

/** The most conversations one call answers. */
export const PAGE = 50;
/** Google may answer an empty page with more behind it; each page counts as ten of the day's calls. */
const MOST_PAGES = 4;

/**
 * The messages a search finds in one account, newest first. Google searches conversations and
 * answers up to five messages of each, so a message beside the one that matched can be among them.
 * What it leaves out it says by kind and number alone, page by page, and so does this.
 */
export const searchByTools = (
  account: string | undefined,
  query: string,
  limit: number
) =>
  Effect.gen(function* searchThreads() {
    const found: Message[] = [];
    const leftOut = new Map<LeftOutReason, number>();
    let pageToken = "";
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const asked = {
        pageSize: Math.min(limit - found.length, PAGE),
        query,
        view: "THREAD_VIEW_MINIMAL",
      };
      const {
        nextPageToken = "",
        omittedContent,
        threads = [],
      } = yield* tools.callTool(
        "search_threads",
        {
          account,
          arguments: pageToken === "" ? asked : { ...asked, pageToken },
        },
        Threads
      );
      found.push(
        ...threads.flatMap(({ id, messages = [] }) =>
          messages.map((message) => summaryOf(id, message))
        )
      );
      for (const each of omittedContent?.omittedReasonCounts ?? []) {
        const reason = reasonOf(each.reason);
        leftOut.set(
          reason,
          (leftOut.get(reason) ?? 0) + (each.omittedCount ?? 0)
        );
      }
      pageToken = nextPageToken;
      if (found.length >= limit || pageToken === "") {
        break;
      }
    }
    return {
      left_out: Array.from(leftOut, ([reason, count]) => ({ count, reason })),
      messages: found
        .toSorted((a, b) => b.received_at.localeCompare(a.received_at))
        .slice(0, limit),
      more_pages: found.length > limit || pageToken !== "",
    };
  });
