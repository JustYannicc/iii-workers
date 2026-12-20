// Inspect a bounded copy only for capped callers. Drop it on end or overflow.
// A partial body cannot establish the number of candidates or exclude stored context.
import type { IncomingMessage } from "node:http";

import { Option, Schema } from "effect";

export interface UsageBound {
  input?: number;
  output?: number;
  model?: string;
  candidates?: number;
}

const count = Schema.Int.check(Schema.isGreaterThan(0));
const parse = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      model: Schema.optionalKey(Schema.NonEmptyString),
      n: Schema.optionalKey(count),
      candidateCount: Schema.optionalKey(count),
      generationConfig: Schema.optionalKey(
        Schema.Struct({ candidateCount: Schema.optionalKey(count) })
      ),
    })
  )
);
const text = Schema.String.check(
  Schema.makeFilter((value) => !/(?:https?:|data:|file:|www\.)/iu.test(value))
);
const message = Schema.Struct({
  role: Schema.Literals(["user", "assistant", "system", "developer"]),
  content: text,
});
const messages = Schema.Array(message);
const plain = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      model: Schema.String,
      input: Schema.optionalKey(Schema.Union([text, messages])),
      messages: Schema.optionalKey(messages),
      instructions: Schema.optionalKey(text),
      system: Schema.optionalKey(text),
      stream: Schema.optionalKey(Schema.Boolean),
      temperature: Schema.optionalKey(Schema.Finite),
      n: Schema.optionalKey(count),
      candidateCount: Schema.optionalKey(count),
      max_tokens: Schema.optionalKey(Schema.Int),
      max_completion_tokens: Schema.optionalKey(Schema.Int),
      max_output_tokens: Schema.optionalKey(Schema.Int),
    })
  ),
  { onExcessProperty: "error" }
);

const MAX_BODY = 256 * 1024;

export const requestBound = () => {
  const bound: UsageBound = {};
  const chunks: Buffer[] = [];
  let size = 0;
  return {
    bound,
    feed: (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) {
        chunks.push(chunk);
      } else {
        chunks.length = 0;
      }
    },
    end: () => {
      if (size > MAX_BODY) {
        return;
      }
      const json = Buffer.concat(chunks).toString("utf-8");
      chunks.length = 0;
      const body = Option.getOrUndefined(parse(json));
      if (body === undefined) {
        return;
      }
      if (body.model !== undefined) {
        bound.model = body.model;
      }
      bound.candidates = Math.max(
        body.n ?? 1,
        body.candidateCount ?? 1,
        body.generationConfig?.candidateCount ?? 1
      );
      const known = Option.getOrUndefined(plain(json));
      if (known?.messages !== undefined || known?.input !== undefined) {
        bound.input = size;
      }
    },
  };
};

export const countRequest = (req: IncomingMessage) => {
  const reader = requestBound();
  req.on("data", reader.feed);
  req.once("end", reader.end);
  return reader.bound;
};
