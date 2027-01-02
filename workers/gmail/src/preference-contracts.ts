// Gmail's settings a person may read and change with their own sign-in: IMAP, POP, language,
// the vacation responder, and reading auto-forwarding and forwarding addresses. Fields keep
// Google's names. Changing auto-forwarding and adding or removing forwarding addresses is allowed
// only to a service account with domain-wide authority, so it is not here.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { FieldNotKnown, HANDS_BACK, RunFailure, WriteFailure } from "./asks.ts";
import { service } from "./service.ts";
import { updateAnyImap, updateAnyPop } from "./setting-asks-contracts.ts";
import {
  AutoForwarding,
  ForwardingAddress,
  Imap,
  Language,
  Pop,
  Vacation,
} from "./setting-shapes.ts";
import { AddressInPath } from "./thin.ts";

const { account, Failure } = service;

export const getAutoForwarding = defineFunction({
  title: "Check automatic forwarding",
  ...reads,
  description:
    "Reads whether a Gmail account forwards all its mail, and where. Changing it is allowed only to a domain administrator's service account; a person changes it in Gmail.",
  error: Failure,
  id: "gmail::settings::auto-forwarding::get",
  input: Schema.Struct({ account }),
  output: AutoForwarding,
});

export const getImap = defineFunction({
  title: "Show the IMAP settings",
  ...reads,
  description: "Reads the IMAP settings of a Gmail account.",
  error: Failure,
  id: "gmail::settings::imap::get",
  input: Schema.Struct({ account }),
  output: Imap,
});

export const getPop = defineFunction({
  title: "Show the POP settings",
  ...reads,
  description: "Reads the POP settings of a Gmail account.",
  error: Failure,
  id: "gmail::settings::pop::get",
  input: Schema.Struct({ account }),
  output: Pop,
});

export const getLanguage = defineFunction({
  title: "Show the display language",
  ...reads,
  description: "Reads the display language of a Gmail account.",
  error: Failure,
  id: "gmail::settings::language::get",
  input: Schema.Struct({ account }),
  output: Language,
});

export const getVacation = defineFunction({
  title: "Show the automatic reply",
  ...reads,
  description: "Reads the vacation responder (auto-reply) of a Gmail account.",
  error: Failure,
  id: "gmail::settings::vacation::get",
  input: Schema.Struct({ account }),
  output: Vacation,
});

const LEAVES =
  "Only the fields given change: the others go to Gmail as they are now, and one that Gmail does not say and the call leaves out fails with FieldNotKnown, changing nothing.";

export const updateImap = defineFunction({
  title: "Change the IMAP settings",
  ...writes,
  description: `Changes the IMAP settings of a Gmail account. ${LEAVES} ${HANDS_BACK} One that deletes mail for good (expungeBehavior deleteForever) fails with AsksFirst, changing nothing: ${updateAnyImap.id} sets it.`,
  error: Schema.Union([RunFailure, FieldNotKnown]),
  id: "gmail::settings::imap::update",
  input: Schema.Struct({ ...Imap.fields, account }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ ...Imap.fields, before: Imap }),
});

export const updatePop = defineFunction({
  title: "Change the POP settings",
  ...writes,
  description: `Changes the POP settings of a Gmail account. ${LEAVES} ${HANDS_BACK} One that bins every mail fetched (disposition trash) fails with AsksFirst, changing nothing: ${updateAnyPop.id} sets it.`,
  error: Schema.Union([RunFailure, FieldNotKnown]),
  id: "gmail::settings::pop::update",
  input: Schema.Struct({ ...Pop.fields, account }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ ...Pop.fields, before: Pop }),
});

export const updateLanguage = defineFunction({
  title: "Change the display language",
  ...writes,
  description: `Changes the display language of a Gmail account. The fields given replace the current ones, as Gmail's update does: read them first and send the whole set. ${HANDS_BACK}`,
  error: WriteFailure,
  id: "gmail::settings::language::update",
  input: Schema.Struct({ ...Language.fields, account }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ ...Language.fields, before: Language }),
});

export const turnOffVacation = defineFunction({
  title: "Turn off the automatic reply",
  ...writes,
  description:
    "Turns the vacation responder (auto-reply) of a Gmail account off and leaves its subject, text and times as they are. Turning it on again is gmail::settings::vacation::update, which asks the person.",
  error: WriteFailure,
  id: "gmail::settings::vacation::turn-off",
  input: Schema.Struct({ account }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ ...Vacation.fields, before: Vacation }),
});

export const listForwardingAddresses = defineFunction({
  title: "List forwarding addresses",
  ...reads,
  description:
    "Lists the addresses a Gmail account may forward to, each with whether it was verified.",
  error: Failure,
  id: "gmail::settings::forwarding-addresses::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    forwardingAddresses: Schema.Array(ForwardingAddress),
  }),
});

export const getForwardingAddress = defineFunction({
  title: "Show a forwarding address",
  ...reads,
  description: "Reads one forwarding address of a Gmail account.",
  error: Failure,
  id: "gmail::settings::forwarding-addresses::get",
  input: Schema.Struct({ account, forwardingEmail: AddressInPath }),
  output: ForwardingAddress,
});
