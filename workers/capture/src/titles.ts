import { Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { MAX_TITLE_CONTEXT } from "./history.ts";
import { graphemePrefix } from "./sample.ts";

const MAX_TITLE_LENGTH = 39;
const MAX_TITLE_WORDS = 8;

export class InvalidCaptureTitle extends Schema.TaggedError<InvalidCaptureTitle>()(
  "InvalidCaptureTitle",
  {
    reason: Schema.Literals([
      "empty_context",
      "context_too_long",
      "invalid_output",
    ]),
  }
) {}

/** Keep title output plain and short, even for long compounds or scripts without spaces. */
export const sanitizeTitle = (candidate: string): string => {
  const plain = candidate
    .normalize("NFC")
    .replaceAll(/[\p{Cc}\p{Cf}]/gu, (character) =>
      character === "\u200C" || character === "\u200D" ? character : " "
    )
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (/[<>[\]]|(?:javascript|data|file|vbscript)\s*:|:\/\//iu.test(plain)) {
    throw new InvalidCaptureTitle({ reason: "invalid_output" });
  }
  const name = plain
    .replace(/^[\s"'“”‘’`*_#-]+/u, "")
    .split(" ")
    .slice(0, MAX_TITLE_WORDS)
    .join(" ");
  const bounded = graphemePrefix(name, MAX_TITLE_LENGTH);
  const lastSpace = bounded.lastIndexOf(" ");
  const end =
    bounded.length < name.length &&
    lastSpace >= 12 &&
    name[bounded.length] !== " "
      ? lastSpace
      : bounded.length;
  const title = bounded
    .slice(0, end)
    .replace(/[\s"'“”‘’`*_.,!?;:]+$/u, "")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(title)) {
    throw new InvalidCaptureTitle({ reason: "invalid_output" });
  }
  return title;
};

/** Keep model input within the limit agreed for capture title context. */
export const validateTitleContext = (context: string): string => {
  const content = context.trim();
  if (content === "") {
    throw new InvalidCaptureTitle({ reason: "empty_context" });
  }
  if (context.length > MAX_TITLE_CONTEXT) {
    throw new InvalidCaptureTitle({ reason: "context_too_long" });
  }
  return content;
};

const routerTitle = defineFunction({
  description: "Write a short title for a note with the router's small model.",
  id: "router::title",
  input: Schema.Struct({ kind: Schema.Literal("note"), text: Schema.String }),
  output: Schema.Struct({ title: Schema.String, model: Schema.String }),
});

// llm-router 1.8 can spend 105 seconds trying models and recommends 120 for the call.
export const TITLE_TIMEOUT_MS = 120_000;

const ROUTER_CODE = /\b(?:router\/[a-z_]+|function_not_found)\b/u;
const NO_CONNECTION =
  /\b(?:ECONNREFUSED|connection[ _](?:failed|refused)|failed to connect)\b/iu;

/** Only a failed title call can give a try back, never a failed write after it. */
export const titleFailure = (error: CallFailed) => {
  if (error.functionId !== routerTitle.id) {
    return "unknown";
  }
  // The SDK can wrap the router's code in the message of a generic failure.
  const detail =
    error.code === "invocation_failed" || error.code === "UNKNOWN"
      ? error.message
      : error.code;
  const code = ROUTER_CODE.exec(detail)?.[0];
  if (
    code === "router/no_model" ||
    code === "function_not_found" ||
    (code === undefined && NO_CONNECTION.test(detail))
  ) {
    return "unanswered";
  }
  return code === "router/bad_answer" ? "rejected" : "unknown";
};

export const generateTitle = (
  context: string
): Effect.Effect<string, CallFailed | InvalidCaptureTitle, IIIWorker> =>
  Effect.gen(function* askRouter() {
    const text = yield* Effect.try({
      try: () => validateTitleContext(context),
      catch: (error) =>
        error instanceof InvalidCaptureTitle
          ? error
          : new InvalidCaptureTitle({ reason: "empty_context" }),
    });
    const { title } = yield* call(
      routerTitle,
      { kind: "note", text },
      {
        timeout: TITLE_TIMEOUT_MS,
      }
    );
    return yield* Effect.try({
      try: () => sanitizeTitle(title),
      catch: () => new InvalidCaptureTitle({ reason: "invalid_output" }),
    });
  });
