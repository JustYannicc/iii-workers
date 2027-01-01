// Sends a mail that is written in the call, once the person allowed exactly that call. Nothing is kept
// as a draft, so a send that may have gone out is never made again: whoever called is told to look.
import { given, ServiceUnavailable } from "connect/service";
import { byRoute, onItsWay } from "connect/tools";
import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { InvalidMessage } from "./compose-contracts.ts";
import { addresses, prepare } from "./compose.ts";
import { ME } from "./google.ts";
import { surelyOne } from "./mime.ts";
import { lower } from "./people.ts";
import { answerOf, lookFirst, untilTaken } from "./send-approved.ts";
import { listSendAs } from "./send-as-contracts.ts";
import { Sent } from "./send-by-tools.ts";
import { describeSendMessage, sendMessage } from "./send-mail-contracts.ts";
import { service } from "./service.ts";
import { gmailTools } from "./tools.ts";
import { onceKnown } from "./whose.ts";

/** Writes the mail, which may read the one it answers, and asks Gmail to send it. */
const written = Effect.fnUntraced(function* written(
  input: typeof sendMessage.input.Type
) {
  const { raw, threadId } = yield* prepare(input).pipe(onceKnown);
  // Small enough for JSON, since the contract says how long a text may be:
  // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send
  const answer = yield* answerOf({
    account: input.account,
    body: { raw, ...given({ threadId }) },
    method: "POST",
    path: `${ME}/messages/send`,
  }).pipe(
    onceKnown,
    Effect.catch((error) =>
      Effect.succeed({ result: "not_sent" as const, why: error })
    )
  );
  const log = yield* EvlogLogger;
  log.set({
    gmail: {
      send: answer.result,
      ...(answer.result === "sent" && { message_id: answer.message.id }),
    },
  });
  return answer;
});

// Only send-as::list may ask the API here. Give it its own invocation so connect can apply
// the account's choice for functions without a tool, also on a new run after a question.
const checkSender = (account: string | undefined, from: string) =>
  Effect.gen(function* check() {
    const { sendAs } = yield* call(
      listSendAs,
      account === undefined ? {} : { account },
      { dispatch: "remote" }
    ).pipe(
      Effect.mapError(
        () =>
          new ServiceUnavailable({
            not_sent: true,
            reason:
              "The account's sending addresses could not be read. Nothing was sent. Check whether gmail::send-as::list is allowed for this account, or send the mail in Gmail.",
            service: service.id,
          })
      )
    );
    const defaults = sendAs.filter((alias) => alias.isDefault === true);
    const [sender] = defaults;
    const wanted = surelyOne(from);
    if (
      defaults.length !== 1 ||
      sender === undefined ||
      surelyOne(sender.sendAsEmail)?.email !== sender.sendAsEmail
    ) {
      return yield* new InvalidMessage({
        reason:
          "Gmail did not identify one default sending address. Nothing was sent. Check the account in Gmail.",
      });
    }
    if (wanted === null || lower(wanted.email) !== lower(sender.sendAsEmail)) {
      return yield* new InvalidMessage({
        reason:
          "On this account Google's tool sends only from the default sending address. Give the default shown by gmail::send-as::list as from, or send the mail in Gmail. Nothing was sent.",
      });
    }
    if (wanted.name !== null && wanted.name !== sender.displayName) {
      return yield* new InvalidMessage({
        reason:
          "Google's tool cannot set a different sender name. Give the default address alone as from, or send the mail in Gmail. Nothing was sent.",
      });
    }
  });

const plain = (field: string, entries: readonly string[] | undefined) =>
  addresses(field, entries).pipe(
    Effect.map((people) => people.map(({ email }) => email))
  );

// https://developers.google.com/workspace/gmail/api/reference/mcp/tools_list/send_message
const writtenByTools = (input: typeof sendMessage.input.Type) =>
  Effect.gen(function* sendOnce() {
    const { account, body, from, subject, reply_to_message_id } = input;
    const to = yield* plain("to", input.to);
    const cc = yield* plain("cc", input.cc);
    const bcc = yield* plain("bcc", input.bcc);
    yield* checkSender(account, from);
    const sent = yield* gmailTools
      .callTool(
        "send_message",
        {
          account,
          arguments: {
            body,
            includeSignature: false,
            subject,
            to,
            ...(input.cc !== undefined && { cc }),
            ...(input.bcc !== undefined && { bcc }),
            ...(reply_to_message_id !== undefined && {
              replyToMessageId: reply_to_message_id,
            }),
          },
        },
        Sent
      )
      .pipe(
        Effect.mapError((why) => {
          if (!("may_have_run" in why && why.may_have_run)) {
            return why;
          }
          // The limit and size errors have no place to tell the person where to look.
          if (why._tag === "ToolRefused" || why._tag === "AnswerTooLarge") {
            return new ServiceUnavailable({
              may_have_run: true,
              reason:
                "The mail may have gone out. Look under Sent in Gmail before sending it again.",
              service: service.id,
            });
          }
          return lookFirst(why);
        })
      );
    return {
      result: "sent" as const,
      message: {
        id: sent.id,
        thread_id: sent.threadId,
        label_ids: sent.labelIds ?? [],
      },
    };
  });

const sendMessageLive = implement(sendMessage, (input) =>
  Effect.gen(function* send() {
    yield* requirePersonApproval(sendMessage);
    const answer = yield* byRoute({
      api: () => untilTaken(written(input)),
      tools: () => writtenByTools(input),
    }).pipe(onItsWay(service, input.account));
    if (answer.result === "sent") {
      return answer.message;
    }
    return yield* Effect.fail(
      answer.result === "may_have_gone_out" ? lookFirst(answer.why) : answer.why
    );
  })
);

export const sendMailFunctions = [
  sendMessageLive,
  implementDescription(describeSendMessage, describeSendMessage.line),
] as const;
