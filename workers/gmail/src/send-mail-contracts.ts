// Sending a mail in one call: a new one, or an answer in its conversation. The call holds all of it as
// the person reads it before they allow it, so there is no draft to make and read first. What a call
// cannot show, such as a file or formatting, goes through a draft (draft-send-contracts.ts).
import { Id } from "connect/service";
import { toolFailures } from "connect/tool-contract";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { askedWithTotals } from "person-approval/line";

import { ASKS, SendFailure } from "./asks.ts";
import { InvalidMessage, MessageSent, TooLarge } from "./compose-contracts.ts";
import { surelyOne } from "./mime.ts";
import { writtenLine } from "./send-line.ts";
import { MOST_TEXT } from "./sendable.ts";
import { service } from "./service.ts";

const SEND = { id: "gmail::messages::send" };

const ONE_EACH =
  "one entry for each person, as ada@example.com or Ada Lovelace <ada@example.com>. Google's tools send only the address";

const send = askedWithTotals(
  Schema.Struct({
    account: service.account,
    bcc: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: `Blind copies, ${ONE_EACH}.`,
      })
    ),
    body: Schema.String.annotate({
      description: `The whole text, plain, with its greeting and closing: Gmail adds no signature. Lines break only where it breaks them. At most ${MOST_TEXT} characters; a longer one goes as a file of a draft.`,
    }),
    cc: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: `Copies, ${ONE_EACH}. Nobody is added on an answer.`,
      })
    ),
    from: Schema.String.annotate({
      description:
        "The address it is sent from, which the person reads too: the account's own or a verified send-as alias, as gmail::send-as::list has them. On an answer the one of them the mail came to. Without a name it goes out with the one in Gmail's settings. Through Google's tools only the account's default sending address and configured sender name work. The worker checks this with gmail::send-as::list.",
    }),
    reply_to_message_id: Schema.optionalKey(
      Id.annotate({
        description:
          "Answer this message: the mail joins its conversation. to, cc and subject are still what the call says.",
      })
    ),
    subject: Schema.String.annotate({
      description:
        "The subject. On an answer the one of the mail answered, with Re: before it unless it has that already, or Gmail starts a new conversation.",
    }),
    to: Schema.Array(Schema.String).annotate({
      description: `Recipients, ${ONE_EACH}. On an answer everyone in reply_to of gmail::messages::read, or its from where that is null or only the person; where the person wrote that mail themself, its to. Where gmail::messages::read says reply_to_unknown, the person checks the reply address in Gmail first.`,
    }),
  }),
  writtenLine,
  ({ bcc = [], body, cc = [], from, subject, to }) => {
    const people = [...to, ...cc, ...bcc];
    if (people.length === 0) {
      return "the mail goes to nobody";
    }
    if (people.some((each) => surelyOne(each) === null)) {
      return "an entry of to, cc or bcc is not surely one email address: give one entry for each person";
    }
    if (surelyOne(from) === null) {
      return "from is not surely one email address";
    }
    if ([subject, from, ...people].some((each) => /[\r\n\0]/u.test(each))) {
      return "the subject or a name has a line break";
    }
    return body.length > MOST_TEXT
      ? "the text is too long to be read in a call: make it a file of a draft, with gmail::drafts::create"
      : undefined;
  },
  "it holds too much for one line beside whom it goes to: use shorter names, or addresses alone"
);

export const sendMessage = defineFunction({
  title: "Send an email",
  ...writes,
  ...SEND,
  approvalDescribe: describeId(SEND),
  description: `Sends a mail from a Gmail account in one call: a new one, or with reply_to_message_id an answer in its conversation. ${ASKS} They are shown the whole call: everybody it goes to, the subject and the whole text. Plain text without files; a mail with files or formatting, a forward, or one the person wants to see in Gmail first goes through gmail::drafts::create and gmail::drafts::send. A failure can say that the mail may have gone out: look under Sent before sending it again.`,
  error: Schema.Union([SendFailure, InvalidMessage, TooLarge, ...toolFailures]),
  input: send.input,
  onBehalf: "sends",
  output: MessageSent,
});
export const describeSendMessage = Object.assign(
  describeContract({ ...sendMessage, input: send.described }),
  { line: send.line }
);
