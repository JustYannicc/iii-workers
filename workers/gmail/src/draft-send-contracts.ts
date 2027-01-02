// Sending a draft, now or at a time, on the person's approval of exactly that mail
// (`onBehalf: "sends"`).
import { AccountLabel } from "connect/contracts";
import { toolFailures } from "connect/tool-contract";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { askedWithTotals, leavesNamesOut } from "person-approval/line";

import { ASKS, NotShownWhole, SendFailure, showsWhole } from "./asks.ts";
import { DraftNotFound, MessageSent } from "./compose-contracts.ts";
import { isCountable } from "./people.ts";
import { InvalidTime, Scheduled } from "./scheduled-contracts.ts";
import { sendLine } from "./send-line.ts";
import { mailLine, ofDraft } from "./sendable.ts";
import { momentOf } from "./times.ts";
import type { Line } from "./words.ts";

const SEND = { id: "gmail::drafts::send" };
const SendInput = Schema.Struct(ofDraft);
/** The same line, to ask whether a mail has room in it. */
const readable = askedWithTotals(SendInput, sendLine);
const send = askedWithTotals(
  SendInput,
  sendLine,
  (mail) => {
    if (mail.to.length + mail.cc.length + mail.bcc.length === 0) {
      return "the mail goes to nobody";
    }
    return isCountable(mail) || Schema.is(readable.input)(mail)
      ? undefined
      : "it holds a recipient that cannot be read as one address: send this draft in Gmail";
  },
  "it holds too much for one line beside whom it goes to: send this draft in Gmail"
);

export const sendDraft = defineFunction({
  title: "Send a draft",
  ...writes,
  ...SEND,
  approvalDescribe: describeId(SEND),
  description: `Sends a draft of a Gmail account as it is now, to the recipients it names. ${ASKS} Read it with gmail::drafts::get and give its sendable with the id. However many recipients, the person is shown the whole call before they allow it. Fails with DraftNotFound when the draft is gone: someone sent or deleted it. A failure can say that the mail may have gone out: look under Sent before sending it again.`,
  error: Schema.Union([
    SendFailure,
    DraftNotFound,
    NotShownWhole,
    ...toolFailures,
  ]),
  input: send.input,
  onBehalf: "sends",
  output: MessageSent,
});
export const describeSendDraft = Object.assign(
  describeContract({ ...sendDraft, input: send.described }),
  { line: send.line }
);

const SCHEDULE = { id: "gmail::scheduled::create" };
const ScheduleInput = Schema.Struct({
  ...ofDraft,
  account: AccountLabel.annotate({
    description:
      "Which connected Google account sends it, such as work. Named, so a later change of the default account does not move the send.",
  }),
  send_at: Schema.String.annotate({
    description:
      "When to send, strictly as an ISO 8601 time with its offset, such as 2026-12-24T08:00:00+01:00. A time already past sends at once.",
  }),
});
export const scheduleLine = (input: typeof ScheduleInput.Type): Line => {
  // The time as the worker read it, never the caller's text.
  const moment = momentOf(input.send_at);
  const line = mailLine("Send", input, (tight) => {
    const said = tight >= 1 ? moment?.short : moment?.said;
    return ` AT ${said ?? "NO TIME"}`;
  });
  return moment === null
    ? {
        ...line,
        refused:
          "send_at is not an ISO 8601 time with its offset, such as 2026-12-24T08:00:00+01:00",
      }
    : line;
};

export const createScheduled = defineFunction({
  title: "Schedule a draft",
  ...writes,
  ...SCHEDULE,
  approvalDescribe: describeId(SCHEDULE),
  description: `Sends a draft of a Gmail account at a time. ${ASKS} Make the draft with gmail::drafts::create, read it with gmail::drafts::get and give its sendable with the id. The person must see the whole call, including the whole text, before they allow it. The draft stays in Gmail until then. When it is changed before the time, it is not sent, the send is listed as changed and the person is told: schedule it again. When it is sent or deleted first, nothing is sent.`,
  error: Schema.Union([SendFailure, DraftNotFound, NotShownWhole, InvalidTime]),
  // The line can shorten the text even when every field fits on the gate's card.
  input: ScheduleInput.check(showsWhole(scheduleLine).annotate(leavesNamesOut)),
  onBehalf: "sends",
  output: Scheduled,
});
export const describeCreateScheduled = describeContract({
  ...createScheduled,
  input: ScheduleInput,
});
