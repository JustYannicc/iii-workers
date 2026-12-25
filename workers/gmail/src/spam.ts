// Reporting mail as spam, once the person approved it: a few are read first, so that the senders
// the person read are the ones the mail is from.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { heldTo } from "./asks.ts";
import { AT_ONCE, header, ME, Message, Thread } from "./google.ts";
import { addressesIn } from "./mime.ts";
import { isNoDraft, relabelMessages, spam } from "./modify.ts";
import { outcomeOf, outcomesIn } from "./outcomes.ts";
import { lower } from "./people.ts";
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
 * when that is not surely one address, so that none of several is left out.
 */
const senderOf = (message: Message) => {
  const from = header(message.payload?.headers ?? [], "From")?.trim() ?? "";
  const [one = UNKNOWN, ...more] = addressesIn(from);
  return lower(more.length === 0 ? one : from);
};

const mailOf = (account: string | undefined, id: string) =>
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
      Effect.map((message) => [message])
    );

const mailsOf = (account: string | undefined, id: string) =>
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
      Effect.map(({ messages = [] }) => messages)
    );

/** Gmail takes so many messages in one request. */
const MOST = 1000;

/** Moves them to Spam, and says of each whether Gmail took it: one request may fail after another. */
const reported = (account: string | undefined, ids: readonly string[]) =>
  Effect.forEach(
    Array.from({ length: Math.ceil(ids.length / MOST) }, (_, at) =>
      ids.slice(at * MOST, (at + 1) * MOST)
    ),
    (some) =>
      outcomeOf("", relabelMessages(account, some, spam(true))).pipe(
        Effect.map((outcome) => some.map((id) => ({ ...outcome, id })))
      )
  ).pipe(
    Effect.flatMap((all) => outcomesIn(all.flat())),
    Effect.map(({ changed, ...others }) => ({
      ...others,
      message_ids: changed,
    }))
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
      const found = (yield* Effect.all(
        [
          ...message_ids.map((id) => mailOf(account, id)),
          ...thread_ids.map((id) => mailsOf(account, id)),
        ],
        { concurrency: AT_ONCE }
      ))
        .flat()
        .filter(isNoDraft);
      const from = new Set(found.map(senderOf));
      const read = new Set(senders.map(lower));
      yield* heldTo(
        "other_senders",
        from.size === senders.length &&
          [...from].every((each) => read.has(each))
      );
      // The mails just read and no others: one that came into a conversation since stays.
      const ids = [...new Set(found.map(({ id }) => id))];
      return { ...(yield* reported(account, ids)), thread_ids };
    }
    // Conversations are read for their messages, since drafts take no labels.
    const held = yield* Effect.forEach(
      thread_ids,
      (id) => mailsOf(account, id),
      { concurrency: AT_ONCE }
    );
    const ids = [
      ...new Set([
        ...message_ids,
        ...held
          .flat()
          .filter(isNoDraft)
          .map(({ id }) => id),
      ]),
    ];
    return { ...(yield* reported(account, ids)), thread_ids };
  })
);

export const describeReportSpamLive = describing(
  describeReportSpam,
  reportLine
);
