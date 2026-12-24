// Reporting mail as spam, on the person's approval of exactly that call (`onBehalf: "sends"`):
// Google "receives a copy of the email" that is moved to Spam and may analyze it
// (https://support.google.com/mail/answer/1366858). gmail::messages::modify and
// gmail::threads::modify refuse it and name this function.
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ASKS, SendFailure, showsWhole } from "./asks.ts";
import { service } from "./service.ts";
import { whole } from "./words.ts";
import type { Line } from "./words.ts";

/** Up to so many messages and conversations, the line names every sender. */
const FEW = 5;

/** How the sender of a mail without a From is called. */
export const UNKNOWN = "unknown";

const some = <S extends Schema.Top>(of: S, most: number, description: string) =>
  Schema.optionalKey(
    Schema.Array(of)
      .check(Schema.isMinLength(1), Schema.isMaxLength(most), Schema.isUnique())
      .annotate({ description })
  );

const REPORT = { id: "gmail::spam::report" };
const ReportInput = Schema.Struct({
  account: service.account,
  message_ids: some(Id, 1000, "The messages, up to 1000, each once."),
  senders: some(
    Schema.NonEmptyString,
    100,
    `For up to ${FEW} messages and conversations together, and only then: every address the mail is from, each once, without the name, as from in gmail::messages::get or gmail::threads::read gives it; the whole of from where it is not one address, and ${UNKNOWN} where it is null. A conversation counts with all its messages, the account's own answers too. The person reads them when approving, and nothing changes when they are others.`
  ),
  thread_ids: some(
    Id,
    100,
    "The conversations (thread ids), up to 100, each once, with every message in them."
  ),
});
type Report = typeof ReportInput.Type;

const countOf = ({ message_ids = [], thread_ids = [] }: Report) =>
  message_ids.length + thread_ids.length;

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
    people: (senders ?? []).map(whole),
    says: ({ people }) =>
      `Report ${what} as spam, ${people === "" ? "from senders this does not name" : `from ${people}`}. Google gets a copy, and it goes to Spam`,
  };
};

export const reportSpam = defineFunction({
  ...writes,
  ...REPORT,
  approvalDescribe: describeId(REPORT),
  description: `Reports messages and whole conversations of a Gmail account as spam and moves them to Spam; Google gets a copy of them. gmail::messages::modify and gmail::threads::modify with spam: false take them back out. ${ASKS} A conversation with more senders than fit in the line is reported by its messages, fewer at once.`,
  error: SendFailure,
  input: ReportInput.check(
    showsWhole(reportLine),
    Schema.makeFilter((input) => {
      const count = countOf(input);
      if (count === 0) {
        return "give message_ids, thread_ids or both";
      }
      return count <= FEW === (input.senders !== undefined)
        ? true
        : `give senders for up to ${FEW} messages and conversations together, and leave it out for more`;
    })
  ),
  onBehalf: "sends",
  output: Schema.Struct({
    message_ids: Schema.Array(Schema.String),
    thread_ids: Schema.Array(Schema.String),
  }),
});

/** What the person approving it reads; approval-gate calls it. It changes nothing. */
export const describeReportSpam = describeContract({
  ...reportSpam,
  input: ReportInput,
});
