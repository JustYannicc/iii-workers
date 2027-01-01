// Sends a mail that is written in the call, once the person allowed exactly that call. Nothing is kept
// as a draft, so a send that may have gone out is never made again: whoever called is told to look.
import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { prepare } from "./compose.ts";
import { ME } from "./google.ts";
import { answerOf, lookFirst, untilTaken } from "./send-approved.ts";
import { describeSendMessage, sendMessage } from "./send-mail-contracts.ts";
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

const sendMessageLive = implement(sendMessage, (input) =>
  Effect.gen(function* send() {
    yield* requirePersonApproval(sendMessage);
    const answer = yield* untilTaken(written(input));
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
