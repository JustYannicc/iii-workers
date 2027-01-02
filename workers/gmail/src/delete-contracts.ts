// What takes something from the person that nothing gives back, on their approval of exactly that
// call (`onBehalf: "deletes_for_good"`). Each names what goes as Gmail gives it, which the person
// reads, and nothing is deleted when it is otherwise.
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ASKS, SendFailure, showsWhole } from "./asks.ts";
import { DraftNotFound } from "./compose-contracts.ts";
import { Deletable } from "./deletable.ts";
import {
  blockLine,
  certificateLine,
  draftLine,
  keyPairLine,
  labelLine,
} from "./delete-lines.ts";
import { LabelBefore } from "./label-contracts.ts";
import { Blocked } from "./sender-contracts.ts";
import { service } from "./service.ts";
import { AddressInPath, KeyInPath } from "./thin.ts";

const { account } = service;

const HELD =
  "The person reads it when approving, and nothing is deleted when it is otherwise.";
const asGiven = (what: string, by: string) => `${what}, as ${by} gives it.`;

const DRAFT = { id: "gmail::drafts::delete" };
const DraftInput = Schema.Struct({ ...Deletable.fields, account, id: Id });
export const deleteDraft = defineFunction({
  title: "Delete a draft",
  ...writes,
  ...DRAFT,
  approvalDescribe: describeId(DRAFT),
  description: `Deletes a draft of a Gmail account for good, any files in it too; it does not go to the trash. A send scheduled of it does not go out then. Give its id and everything in deletable, as gmail::drafts::list and ::get answer it. ${HELD} ${ASKS} Fails with DraftNotFound when it is already gone.`,
  error: Schema.Union([SendFailure, DraftNotFound]),
  input: DraftInput.check(showsWhole(draftLine)),
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ id: Schema.String }),
});
export const describeDeleteDraft = describeContract({
  ...deleteDraft,
  input: DraftInput,
});

const LABEL = { id: "gmail::labels::delete" };
const LabelInput = Schema.Struct({
  account,
  id: Id,
  name: Schema.String.annotate({
    description: asGiven("Its name", "gmail::labels::list"),
  }),
});
export const deleteLabel = defineFunction({
  title: "Delete a label",
  ...writes,
  ...LABEL,
  approvalDescribe: describeId(LABEL),
  description: `Deletes a label of a Gmail account for good and takes it off every message; the messages stay. How it looked comes back as before, to make one like it; which messages had it does not. ${HELD} ${ASKS}`,
  error: SendFailure,
  input: LabelInput.check(showsWhole(labelLine)),
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ before: LabelBefore, id: Schema.String }),
});
export const describeDeleteLabel = describeContract({
  ...deleteLabel,
  input: LabelInput,
});

const BLOCK = { id: "gmail::senders::block" };
// Gmail reads the address of a filter as it reads a search, where some signs may mean more than
// themselves.
const OneSender = Schema.String.check(
  Schema.isPattern(
    /^[\p{L}\p{N}][^\s\p{C}/\\?#%*|,{}()"<>[\]:;@]*@[^\s\p{C}/\\?#%*|,{}()"<>[\]:;@]+$/u
  )
).annotate({
  description:
    "One email address, such as ada@example.com: it starts with a letter or figure and has none of * | , : ; { } ( ) [ ] < > or a double quote.",
});
const BlockInput = Schema.Struct({ account, address: OneSender });
export const blockSender = defineFunction({
  title: "Block a sender",
  ...writes,
  ...BLOCK,
  approvalDescribe: describeId(BLOCK),
  description: `Blocks a sender in a Gmail account: their mail from now on skips the inbox and goes to Spam, by a filter on their address; to the trash where Gmail refuses Spam in a filter (to says which). Gmail deletes it there after 30 days. ${ASKS} gmail::senders::unblock takes the filter away again.`,
  error: SendFailure,
  input: BlockInput.check(showsWhole(blockLine)),
  onBehalf: "deletes_for_good",
  output: Blocked,
});
export const describeBlockSender = describeContract({
  ...blockSender,
  input: BlockInput,
});

const SMIME = { id: "gmail::send-as::smime::delete" };
const SMIMES = "gmail::send-as::smime::list";
const SmimeInput = Schema.Struct({
  account,
  expiration: Schema.NullOr(Schema.String).annotate({
    description: `${asGiven("When it ends", SMIMES)} null when it gives none.`,
  }),
  id: KeyInPath,
  isDefault: Schema.Boolean.annotate({
    description: `Whether it is the one the address uses: isDefault of ${SMIMES}, false when it gives none.`,
  }),
  issuerCn: Schema.NullOr(Schema.String).annotate({
    description: `${asGiven("Who issued it", SMIMES)} null when it gives none.`,
  }),
  sendAsEmail: AddressInPath,
});
export const deleteSmime = defineFunction({
  title: "Delete a signing certificate",
  ...writes,
  ...SMIME,
  approvalDescribe: describeId(SMIME),
  description: `Deletes an S/MIME certificate of a send-as address and its private key for good: only somebody who has its .p12 file can add it again. ${HELD} ${ASKS}`,
  error: SendFailure,
  input: SmimeInput.check(showsWhole(certificateLine)),
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ id: Schema.String }),
});
export const describeDeleteSmime = describeContract({
  ...deleteSmime,
  input: SmimeInput,
});

const KEYS = { id: "gmail::cse::keypairs::obliterate" };
const KeysInput = Schema.Struct({
  account,
  keyPairId: KeyInPath,
  subjectEmailAddresses: Schema.Array(Schema.String).annotate({
    description: `${asGiven("The addresses it is for", "gmail::cse::keypairs::get")} Empty when it gives none.`,
  }),
});
export const obliterateCseKeyPair = defineFunction({
  title: "Delete an encryption key for good",
  ...writes,
  ...KEYS,
  approvalDescribe: describeId(KEYS),
  description: `Deletes a client-side encryption key pair for good, after it has been off for more than 30 days. Mail encrypted with it can no longer be read by anybody. ${HELD} ${ASKS}`,
  error: SendFailure,
  input: KeysInput.check(showsWhole(keyPairLine)),
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ keyPairId: Schema.String }),
});
export const describeObliterateCseKeyPair = describeContract({
  ...obliterateCseKeyPair,
  input: KeysInput,
});
