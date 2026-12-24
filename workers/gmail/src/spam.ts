// Reporting mail as spam, once the person approved it: a few are read first, so that the senders
// the person read are the ones the mail is from.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { heldTo } from "./asks.ts";
import { AT_ONCE, header, ME, Message, Thread } from "./google.ts";
import { parseAddress, splitAddresses } from "./mime.ts";
import { relabel, spam } from "./modify.ts";
import { service } from "./service.ts";
import {
  describeReportSpam,
  reportLine,
  reportSpam,
  UNKNOWN,
} from "./spam-contracts.ts";
import { describing, takesAll } from "./takes.ts";

const FROM = { format: "metadata", metadataHeaders: "From" } as const;

/**
 * The address a mail is from, in one case, since addresses are the same in any; all its From says
 * when that is not one address, so that none of several is left out.
 */
const senderOf = (message: Message) => {
  const from = header(message.payload?.headers ?? [], "From")?.trim() ?? "";
  const one = splitAddresses(from).length === 1 ? parseAddress(from) : null;
  return (one?.email ?? (from === "" ? UNKNOWN : from)).toLowerCase();
};

const sendersOfMessage = (account: string | undefined, id: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { id },
      path: `${ME}/messages/{id}`,
      query: FROM,
    })
    .pipe(
      service.as(Message),
      Effect.map((message) => [senderOf(message)])
    );

const sendersOfThread = (account: string | undefined, id: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { id },
      path: `${ME}/threads/{id}`,
      query: FROM,
    })
    .pipe(
      service.as(Thread),
      // A conversation without messages is one Gmail does not say the senders of.
      Effect.tap(({ messages = [] }) =>
        heldTo("other_senders", messages.length > 0)
      ),
      Effect.map(({ messages = [] }) => messages.map(senderOf))
    );

export const reportSpamLive = implement(reportSpam, (input) =>
  Effect.gen(function* report() {
    yield* requirePersonApproval(reportSpam);
    yield* takesAll(reportSpam, input);
    const log = yield* EvlogLogger;
    const { account, message_ids = [], senders, thread_ids = [] } = input;
    log.set({
      gmail: { conversations: thread_ids.length, messages: message_ids.length },
    });
    if (senders !== undefined) {
      const found = yield* Effect.all(
        [
          ...message_ids.map((id) => sendersOfMessage(account, id)),
          ...thread_ids.map((id) => sendersOfThread(account, id)),
        ],
        { concurrency: AT_ONCE }
      );
      const from = new Set(found.flat());
      const read = new Set(senders.map((each) => each.toLowerCase()));
      yield* heldTo(
        "other_senders",
        from.size === senders.length &&
          [...from].every((each) => read.has(each))
      );
    }
    yield* relabel("messages", account, message_ids, spam(true));
    yield* relabel("threads", account, thread_ids, spam(true));
    return { message_ids, thread_ids };
  })
);

export const describeReportSpamLive = describing(
  describeReportSpam,
  reportLine
);
