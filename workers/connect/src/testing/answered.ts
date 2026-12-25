// What connect makes of the answer a test gives in a service's place, by connect's own functions: a file
// or a text is read as it is on the way through, so a worker's test meets what its worker would. What
// is missing is a credential to blank, which no test's answer holds: a test says `blanked` itself.
import { Effect, Option } from "effect";
import { isString } from "effect/Predicate";

import {
  answerOf,
  bodyOf,
  contentTypeOf,
  judgeRequest,
  statusOf,
  untrustedAnswer,
  withheldFor,
  withhold,
} from "../api.ts";
import type { request, Service } from "../contracts.ts";
import { answersFile } from "../file-answers.ts";

interface Given {
  readonly body: unknown;
  readonly content_type?: string | null;
  readonly status: number;
}

const isBase64 = (text: string) =>
  Buffer.from(text, "base64").toString("base64") === text;

/** The bytes a service would have sent, where the test's answer says which: a file, or a text by its type. */
const bytesOf = (
  input: typeof request.input.Type,
  { body }: Given,
  type: string | null
): Option.Option<Buffer> => {
  const isFile = input.answer === "base64";
  // A string called JSON, or nothing, is what the JSON held.
  const isText = !isFile && type !== null && !type.includes("json");
  return isString(body) && (isText || (isFile && isBase64(body)))
    ? Option.some(Buffer.from(body, isFile ? "base64" : "utf-8"))
    : Option.none();
};

/** The body and status a worker gets for what the service answered at `path`, sent to `url`. */
export const answeredAs = Effect.fnUntraced(function* answeredAs(
  service: Service,
  input: typeof request.input.Type,
  reply: Given,
  { path, url }: { readonly path: string; readonly url: URL }
) {
  const type = contentTypeOf(reply.content_type ?? undefined);
  const judgedAs = judgeRequest(input, type);
  const sent = bytesOf(input, reply, type);
  if (Option.isNone(sent)) {
    return {
      body: withhold(reply.body, withheldFor(service, path)),
      status: statusOf(service, reply.body, reply.status, judgedAs),
    };
  }
  const bytes = sent.value;
  const read = answerOf(service, [path], bytes, type);
  const isFile = answersFile(service, input, {
    ended: url,
    isPlain: true,
    sent: url,
    status: reply.status,
    untrusted: read.untrusted === true,
  });
  if (!isFile && read.untrusted === true) {
    return yield* untrustedAnswer(service);
  }
  const status = statusOf(service, read.judged, reply.status, judgedAs);
  return {
    ...bodyOf(input, read, { bytes, came: bytes }, { isFile, status }),
    status,
  };
});
