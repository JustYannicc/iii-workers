// Settings that answer people, or lose mail later, on the person's approval of exactly that change
// (`onBehalf`: `"sends"`, `"deletes_for_good"`).
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ASKS, SendFailure, showsWhole } from "./asks.ts";
import { service } from "./service.ts";
import { imapLine, popLine, vacationLine } from "./setting-lines.ts";
import { Imap, Pop, Vacation } from "./setting-shapes.ts";

const { account } = service;

const BEFORE =
  "The fields given replace all of the current ones, which come back as before.";

const VACATION = { id: "gmail::settings::vacation::update" };
const VacationInput = Schema.Struct({ ...Vacation.fields, account });
export const updateVacation = defineFunction({
  ...writes,
  ...VACATION,
  approvalDescribe: describeId(VACATION),
  description: `Changes the vacation responder (auto-reply) of a Gmail account, such as turning it on with a subject, text and an end time; without one it goes on until it is turned off. Most people get it once, and again after four days or once it is changed; mail in Spam or to a mailing list is not answered. restrictToDomain is only for Workspace accounts. ${BEFORE} ${ASKS} gmail::settings::vacation::turn-off turns it off without asking.`,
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
});
export const updateAnyImap = defineFunction({
  ...writes,
  ...IMAP,
  approvalDescribe: describeId(IMAP),
  description: `Changes the IMAP settings of a Gmail account so that mail deleted in a mail program is gone for good (expungeBehavior deleteForever), which gmail::settings::imap::update refuses. A personal account cannot turn IMAP off. ${BEFORE} ${ASKS}`,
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
});
export const updateAnyPop = defineFunction({
  ...writes,
  ...POP,
  approvalDescribe: describeId(POP),
  description: `Changes the POP settings of a Gmail account so that every mail a mail program fetches, received or sent, goes to the bin (disposition trash), which gmail::settings::pop::update refuses. ${BEFORE} ${ASKS}`,
  error: SendFailure,
  input: PopInput.check(showsWhole(popLine)),
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ ...Pop.fields, before: Pop }),
});
export const describeUpdateAnyPop = describeContract({
  ...updateAnyPop,
  input: PopInput,
});
