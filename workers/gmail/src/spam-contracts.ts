// Reporting mail as spam, on the person's approval of exactly that call (`onBehalf: "sends"`):
// Google "receives a copy of the email" that is moved to Spam and may analyze it
// (https://support.google.com/mail/answer/1366858), "and any attachments"
// (https://support.google.com/mail/answer/8253). gmail::messages::modify and
// gmail::threads::modify refuse it and name this function.
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ASKS, SendFailure, showsWhole } from "./asks.ts";
import { Outcomes } from "./outcomes.ts";
import { service } from "./service.ts";
import { addressed } from "./words.ts";
import type { Line } from "./words.ts";

/** Up to so many messages and conversations, the line names every sender. */
const FEW = 5;

/** How the sender of a mail without a From is called. */
export const UNKNOWN = "unknown";

const some = (item: Schema.Codec<string>, description: string) =>
  Schema.optionalKey(Schema.Array(item).annotate({ description }));

const REPORT = { id: "gmail::spam::report" };
const ReportInput = Schema.Struct({
  account: service.account,
  message_ids: some(
    Id,
    "The messages, up to 1000, each once. A draft takes no labels, so Gmail may refuse the call for one."
  ),
  senders: some(
    Schema.NonEmptyString,
    `For up to ${FEW} messages and conversations together, and only then: every address the mail is from, each once, without the name, as from in gmail::messages::get or gmail::threads::read gives it; the whole of from where it is not surely one address, such as a name with another address in it, and ${UNKNOWN} where it is null. A conversation counts with all its messages, the account's own answers too, drafts aside. The person reads them when approving, and nothing changes when they are others.`
  ),
  thread_ids: some(
    Id,
    "The conversations (thread ids), up to 100, each once, with every message in them, drafts aside."
  ),
});
type Report = typeof ReportInput.Type;

const countOf = ({ message_ids = [], thread_ids = [] }: Report) =>
  message_ids.length + thread_ids.length;

const repeats = (all: readonly string[] = []) =>
  new Set(all).size !== all.length;

/** Why a call is refused whatever the person answers, which its line then says. */
const refusedFor = (input: Report) => {
  const { message_ids = [], senders, thread_ids = [] } = input;
  const count = countOf(input);
  if (count === 0) {
    return "it names no mail; give message_ids, thread_ids or both";
  }
  if (message_ids.length > 1000 || thread_ids.length > 100) {
    return "it names too many at once: up to 1000 messages and 100 conversations";
  }
  if (repeats(message_ids) || repeats(thread_ids) || repeats(senders)) {
    return "it names something twice";
  }
  if (count > FEW) {
    return senders === undefined
      ? undefined
      : `it names senders, which only up to ${FEW} messages and conversations take`;
  }
  return (senders ?? []).length === 0
    ? `it does not say from whom; give senders for up to ${FEW} messages and conversations`
    : undefined;
};

const counted = (count: number, one: string, more: string) =>
  count === 0 ? [] : [`${count} ${count === 1 ? one : more}`];

/** What the person approving a report reads. */
export const reportLine = (input: Report): Line => {
  const { account, message_ids = [], senders, thread_ids = [] } = input;
  const what = [
    ...counted(message_ids.length, "mail", "mails"),
    ...counted(thread_ids.length, "whole conversation", "whole conversations"),
  ].join(" and ");
  return {
    account,
    people: (senders ?? []).map(addressed),
    refused: refusedFor(input),
    says: ({ isAmple, people }) =>
      `Report ${what} as spam, ${people === "" ? "from senders this does not name" : `from ${people}`}. Google gets a copy, files too, and it goes to Spam${isAmple ? "; later mail from the same senders may too" : ""}`,
  };
};

export const reportSpam = defineFunction({
  title: "Report mail as spam",
  ...writes,
  ...REPORT,
  approvalDescribe: describeId(REPORT),
  description: `Reports messages and whole conversations of a Gmail account as spam and moves them to Spam; Google gets a copy of them, files too, and later mail from the same senders may go to Spam. More than 1000 messages go in several requests: message_ids are those reported, not_changed and unknown those that were not or may not have been. gmail::messages::modify and gmail::threads::modify with spam: false take them back out. ${ASKS} A conversation with more senders than fit in the line is reported by its messages, fewer at once.`,
  error: SendFailure,
  input: ReportInput.check(showsWhole(reportLine)),
  onBehalf: "sends",
  output: Schema.Struct({
    message_ids: Schema.Array(Schema.String).annotate({
      description:
        "Every message reported, those of the conversations too; empty when they held only drafts.",
    }),
    not_changed: Outcomes.not_changed,
    thread_ids: Schema.Array(Schema.String).annotate({
      description: "The conversations as named in the call.",
    }),
    unknown: Outcomes.unknown,
  }),
});

/** What the person approving it reads; approval-gate calls it. It changes nothing. */
export const describeReportSpam = describeContract({
  ...reportSpam,
  input: ReportInput,
});
