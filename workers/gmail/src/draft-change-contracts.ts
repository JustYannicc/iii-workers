// Changing a draft in a way that takes a file, a picture or formatting out of it for good, on the
// person's approval of exactly that call (`onBehalf: "deletes_for_good"`). gmail::drafts::update makes
// every other change.
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import {
  approvalLine,
  asked,
  count,
  cutSized,
  exactList,
  joined,
  line,
  own,
} from "person-approval/line";

import { ASKS, SendFailure } from "./asks.ts";
import {
  ChangeFailure,
  InlineCompose,
  DraftChanged,
} from "./compose-contracts.ts";
import { fileBytes } from "./sendable.ts";

const HELD =
  "The person reads it when approving, and nothing changes when it is otherwise.";
const DRAFT_GET = "gmail::drafts::get";

const ANY = { id: "gmail::drafts::update-any" };
const AnyChange = Schema.Struct({
  ...InlineCompose.fields,
  id: Id,
  file_bytes: fileBytes,
  drop_formatting: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "With body or html: true lets go what the text there now has and the new one does not, such as its signature, a quoted mail, links and pictures, and with body alone its formatting, all of it named in formatting_gone.",
    })
  ),
  files_gone: Schema.Array(Schema.NonEmptyString).annotate({
    description: `Every file that goes, but the pictures in the text: its name as files of ${DRAFT_GET} gives it, once for each file. ${HELD}`,
  }),
  formatting_gone: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString).annotate({
      description: `With drop_formatting: all that goes out of the text, each as goes of the FormattingGoes that gmail::drafts::update fails with has it, such as a signature or 2 links. ${HELD}`,
    })
  ),
  message_id: Schema.String.annotate({
    description: `The id of the draft's message, as ${DRAFT_GET} gives it, which every change of the draft renews.`,
  }),
  pictures_gone: Schema.Array(Schema.NonEmptyString).annotate({
    description: `Every picture that goes out of the text: the name of each file that goes and has in_text: true in ${DRAFT_GET}. ${HELD}`,
  }),
  subject_now: Schema.NullOr(Schema.String).annotate({
    description: `The draft's subject before the change, as ${DRAFT_GET} gives it, by which the person knows it; null when it has none. ${HELD}`,
  }),
});
type AnyInput = typeof AnyChange.Type;

/** Everything the call gives of the message, in the line's words. */
const givenIn = ({ body, forward_message_id, html, ...input }: AnyInput) => {
  // Below an emptied text a forwarded mail still stands.
  const below = forward_message_id === undefined ? "" : "a forwarded mail";
  const text = (given: string | undefined) =>
    given === undefined ? undefined : `${given}${below}`;
  return [
    { given: text(body), said: own("text") },
    {
      given: text(html),
      said: body === undefined ? own("text as HTML") : own("HTML"),
    },
    { given: input.subject, said: own("subject") },
    { given: input.to?.join(""), said: own("To") },
    { given: input.cc?.join(""), said: own("Cc") },
    { given: input.bcc?.join(""), said: own("Bcc") },
    { given: input.from, said: own("From") },
  ].filter(({ given }) => given !== undefined);
};

/** How many files are there afterwards; nobody knows here how many a forwarded mail brings. */
const filesThen = (given: number, isForward: boolean) => {
  if (given === 0) {
    return isForward ? own("none but the forwarded mail's") : own("none");
  }
  return isForward ? line`${given} and the forwarded mail's` : line`${given}`;
};

/**
 * What is there afterwards. gmail::drafts::update could change it without asking, and the old comes
 * back as before; the call cannot say which of the files it gives were there already.
 */
const afterwards = (input: AnyInput) => {
  const { attachments, forward_message_id, reply_all, reply_to_message_id } =
    input;
  const given = givenIn(input);
  const isEmpty = (each: (typeof given)[number]) => each.given?.trim() === "";
  const emptied = given.filter(isEmpty).map(({ said }) => said);
  const answer =
    reply_all === true
      ? own("made an answer to all")
      : own("made an answer to a mail");
  // With files given they are counted with them, below.
  const forwarded =
    attachments === undefined
      ? own("a forwarded mail with its files")
      : own("a forwarded mail");
  const changed = [
    ...given.filter((each) => !isEmpty(each)).map(({ said }) => said),
    ...(reply_to_message_id === undefined ? [] : [answer]),
    ...(forward_message_id === undefined ? [] : [forwarded]),
  ];
  return [
    ...(attachments === undefined
      ? []
      : [
          line`Files then: ${filesThen(attachments.length, forward_message_id !== undefined)}`,
        ]),
    ...(changed.length === 0 ? [] : [line`Also changed: ${joined(changed)}`]),
    ...(emptied.length === 0 ? [] : [line`Emptied: ${joined(emptied)}`]),
  ];
};

const changeLine = (input: AnyInput) => {
  const {
    account,
    files_gone,
    formatting_gone = [],
    pictures_gone,
    subject_now,
  } = input;
  const goes = [
    ...(files_gone.length === 0 ? [] : [exactList(files_gone)]),
    ...(pictures_gone.length === 0
      ? []
      : [
          line`${count(pictures_gone.length, "picture")} in its text (${exactList(pictures_gone)})`,
        ]),
    ...(formatting_gone.length === 0
      ? []
      : [line`parts of its text (${exactList(formatting_gone)})`]),
  ];
  const draft =
    subject_now === null ? own("without a subject") : cutSized(subject_now);
  return approvalLine(
    joined(
      [
        line`Take out of the draft ${draft} FOR GOOD: ${joined(goes, own(" and "))}`,
        ...afterwards(input),
      ],
      own(". ")
    ),
    { account }
  );
};

const NO_ROOM =
  "one line has no room for all that goes: take the files and pictures out in several calls";
/** The same line, to ask whether all that goes has room in it. */
const readable = asked(AnyChange, changeLine);
const anyChange = asked(AnyChange, changeLine, (input) => {
  const { formatting_gone = [] } = input;
  const isNamed = formatting_gone.length > 0;
  const isTextGiven = input.body !== undefined || input.html !== undefined;
  if (
    isNamed !== (input.drop_formatting === true) ||
    (isNamed && !isTextGiven)
  ) {
    return "formatting goes only with body or html, drop_formatting: true, and all that goes in formatting_gone";
  }
  if (!isNamed && input.files_gone.length + input.pictures_gone.length === 0) {
    return "it names nothing that goes: gmail::drafts::update makes such a change";
  }
  // Each may be the only one there is, so none of their names is left out.
  if (Schema.is(readable.input)(input)) {
    return;
  }
  return isNamed
    ? `${NO_ROOM}, the formatting in one of its own, or keep it in the new text`
    : NO_ROOM;
});

export const updateAnyDraft = defineFunction({
  title: "Change a draft others see",
  ...writes,
  ...ANY,
  approvalDescribe: describeId(ANY),
  description: `Changes a draft of a Gmail account as gmail::drafts::update does, where that takes a file, a picture or formatting out of it for good: Gmail keeps no old version of a draft, and before gives only the names of its files. ${ASKS} Read the draft with ${DRAFT_GET}, and name in files_gone and pictures_gone all that the change takes out, no more: goes of the AsksFirst that gmail::drafts::update fails with says which. Where body or html takes a signature, a quoted mail, links or formatting out, give drop_formatting: true and, in formatting_gone, goes of the FormattingGoes it fails with, whose files says which files and pictures go too. What has no room in the line the person reads goes in several calls, formatting in one of its own. NotWhatWasApproved: nothing was changed, since something else would go or the draft was another already. NotHandedBack: nor was it, since the draft was changed while this was on its way.`,
  error: Schema.Union([ChangeFailure, SendFailure]),
  input: anyChange.input,
  onBehalf: "deletes_for_good",
  output: DraftChanged,
});
export const describeUpdateAnyDraft = Object.assign(
  describeContract({ ...updateAnyDraft, input: anyChange.described }),
  { line: anyChange.line }
);
