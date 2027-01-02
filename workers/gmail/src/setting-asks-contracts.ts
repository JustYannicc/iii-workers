// Settings that answer people, or lose mail later, on the person's approval of exactly that change
// (`onBehalf`: `"sends"`, `"deletes_for_good"`).
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ASKS, SendFailure, showsWhole } from "./asks.ts";
import { service } from "./service.ts";
import { imapLine, popLine } from "./setting-lines.ts";
import { Imap, Pop, Vacation } from "./setting-shapes.ts";
import { vacationLine } from "./vacation-line.ts";

const { account } = service;

const KEEPS =
  "Only the fields given change; the others stay as now says, which the person reads with the rest. What it was comes back as before. Gmail replaces the whole setting, so whether it is on, and every other field that cannot be left empty, has to be said by the call or by now; else it is refused by name.";

const Now = <S extends Schema.Top>(setting: S, get: string) =>
  setting.annotate({
    description: `The whole setting as ${get} gives it now. Nothing changes when it is otherwise.`,
  });
const Time = (what: string) =>
  Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description: `${what}, in milliseconds since 1970, as text; null for none.`,
    })
  );

const VACATION = { id: "gmail::settings::vacation::update" };
const VacationInput = Schema.Struct({
  ...Vacation.fields,
  account,
  endTime: Time("When it stops answering"),
  now: Now(Vacation, "gmail::settings::vacation::get"),
  startTime: Time("When it starts answering"),
});
export const updateVacation = defineFunction({
  title: "Set the automatic reply",
  ...writes,
  ...VACATION,
  approvalDescribe: describeId(VACATION),
  description: `Changes the vacation responder (auto-reply) of a Gmail account, such as turning it on with a subject, text and an end time; without one it goes on until it is turned off. Most people get it once, and again after four days or once it is changed; mail in Spam or to a mailing list is not answered. restrictToDomain is only for Workspace accounts. ${KEEPS} ${ASKS} gmail::settings::vacation::turn-off turns it off without asking.`,
  error: SendFailure,
  input: VacationInput.check(showsWhole(vacationLine)),
  onBehalf: "sends",
  output: Schema.Struct({ ...Vacation.fields, before: Vacation }),
});
export const describeUpdateVacation = describeContract({
  ...updateVacation,
  input: VacationInput,
});

const IMAP = { id: "gmail::settings::imap::update-any" };
const ImapInput = Schema.Struct({
  ...Imap.fields,
  account,
  expungeBehavior: Schema.Literal("deleteForever"),
  now: Now(Imap, "gmail::settings::imap::get"),
});
export const updateAnyImap = defineFunction({
  title: "Let mail programs delete mail for good",
  ...writes,
  ...IMAP,
  approvalDescribe: describeId(IMAP),
  description: `Changes the IMAP settings of a Gmail account so that mail deleted in a mail program is gone for good (expungeBehavior deleteForever), which gmail::settings::imap::update refuses. A personal account cannot turn IMAP off. ${KEEPS} ${ASKS}`,
  error: SendFailure,
  input: ImapInput.check(showsWhole(imapLine)),
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ ...Imap.fields, before: Imap }),
});
export const describeUpdateAnyImap = describeContract({
  ...updateAnyImap,
  input: ImapInput,
});

const POP = { id: "gmail::settings::pop::update-any" };
const PopInput = Schema.Struct({
  ...Pop.fields,
  account,
  disposition: Schema.Literal("trash"),
  now: Now(Pop, "gmail::settings::pop::get"),
});
export const updateAnyPop = defineFunction({
  title: "Let fetched mail be deleted",
  ...writes,
  ...POP,
  approvalDescribe: describeId(POP),
  description: `Changes the POP settings of a Gmail account so that every mail a mail program fetches, received or sent, goes to the bin (disposition trash), which gmail::settings::pop::update refuses. ${KEEPS} ${ASKS}`,
  error: SendFailure,
  input: PopInput.check(showsWhole(popLine)),
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ ...Pop.fields, before: Pop }),
});
export const describeUpdateAnyPop = describeContract({
  ...updateAnyPop,
  input: PopInput,
});
