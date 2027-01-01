/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Connect checks the person's answer against the question and the time it was asked.
import { createHash } from "node:crypto";

import { freshNonce, receiptKey, signs } from "approval-receipt";
import { canonicalJson } from "approval-receipt/canonical";
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { Operator } from "./operator.ts";
import { QuestionNumber } from "./tool-failures.ts";
import type { ToolForm } from "./tool-question.ts";
import { ToolWaiting } from "./tool-waiting.ts";

const askQuestion = defineFunction({
  description:
    "Shows the person a question a service asks before it does something.",
  id: "approval::question::ask",
  input: Schema.Struct({
    account: Schema.String,
    choices: Schema.Array(
      Schema.Struct({
        allows: Schema.Boolean,
        label: Schema.String,
        value: Schema.String,
      })
    ),
    /** How many steps of the same call went through at the service before this one. */
    done_before: Schema.Int,
    expires_at: Schema.Int,
    function_id: Schema.String,
    namespace: Schema.String,
    preview: Schema.String,
    request: Schema.String,
    request_digest: Schema.String,
    service: Schema.String,
    title: Schema.String,
  }),
  output: Schema.Struct({ expires_at: Schema.Int, number: QuestionNumber }),
});

const takeAnswer = defineFunction({
  description: "Hands out what the person chose, once.",
  id: "approval::question::take",
  input: Schema.Struct({ nonce: Schema.String, number: QuestionNumber }),
  output: Schema.Struct({
    answered: Schema.Boolean,
    expires_at: Schema.optionalKey(Schema.Int),
    asked_digest: Schema.optionalKey(Schema.String),
    refused: Schema.optionalKey(Schema.String),
    signature: Schema.optionalKey(Schema.String),
    taken_at: Schema.optionalKey(Schema.Int),
    value: Schema.optionalKey(Schema.String),
  }),
});

const overQuestions = defineFunction({
  description: "Which questions nobody can answer any more.",
  id: "approval::question::over",
  input: Schema.Struct({ numbers: Schema.Array(QuestionNumber) }),
  output: Schema.Struct({ over: Schema.Array(QuestionNumber) }),
  readOnly: true,
});

/** The gate's own functions connect calls, for the test that stands in for it. */
export const gateFunctions = { askQuestion, overQuestions, takeAnswer };

/** What is asked: the service's form, and the call it is about. */
export interface ToolQuestion {
  readonly account: string;
  readonly digest: string;
  readonly doneBefore: number;
  readonly form: ToolForm;
  /** The function the engine says called connect. */
  readonly function: string;
  readonly namespace: string;
  readonly request: string;
  readonly service: string;
}

/** The question as Connect asked it, and when its answer expires. */
export interface OpenQuestion {
  readonly askedAt: number;
  readonly number: string;
  readonly askedDigest: string;
  readonly until: number;
}

/** An invalid answer stops this attempt. A question still open can be asked again. */
export type Taken =
  | { readonly _tag: "chose"; readonly value: string; readonly until: number }
  | { readonly _tag: "invalid" }
  | { readonly _tag: "said_no" }
  | { readonly _tag: "none" };

export class Questions extends Context.Service<
  Questions,
  {
    /** Shows it to the person: the number it waits under and until when, or that it cannot. */
    readonly ask: (
      question: ToolQuestion,
      now: number
    ) => Effect.Effect<Option.Option<OpenQuestion>>;
    /** Which of these can be answered no more; none when the gate does not say. */
    readonly over: (
      numbers: readonly string[]
    ) => Effect.Effect<Option.Option<readonly string[]>>;
    /** Whether a service may be told that a form can be shown. */
    readonly ready: Effect.Effect<boolean>;
    /** What the person chose, handed out once. */
    readonly take: (question: OpenQuestion) => Effect.Effect<Taken>;
  }
>()("connect/Questions") {}

/** No gate that can ask: every question is refused. */
export const NO_QUESTIONS = Questions.of({
  ask: () => Effect.succeedNone,
  over: () => Effect.succeedNone,
  ready: Effect.succeed(false),
  take: () => Effect.succeed({ _tag: "none" }),
});

/** Ask for up to one day to answer. */
const ASKED_FOR = 24 * 60 * 60 * 1000;
const MOST_DONE = 99;
const CLOCK_SKEW = 60_000;
const CHOICE_LASTS = 10 * 60_000;
/** Within what a call has left (tool-call.ts). */
const ASK_WITHIN = "5 seconds";
const TAKE_WITHIN = "3 seconds";

const NONE: Taken = { _tag: "none" };
const INVALID: Taken = { _tag: "invalid" };

/** Only the progress count and the question deadline can change on a repeated request. */
export const askedDigest = ({
  done_before: _done,
  expires_at: _end,
  ...content
}: typeof askQuestion.input.Type): string =>
  createHash("sha256").update(canonicalJson(content)).digest("hex");

/** The signed choice covers the question Connect sent and the agreed deadline. */
const answerText = (answer: {
  readonly expires_at: number;
  readonly asked_digest: string;
  readonly nonce: string;
  readonly number: string;
  readonly taken_at: number;
  readonly value: string;
}): string => canonicalJson({ ...answer, kind: "question", v: 2 });

export const questionsLive = Layer.effect(
  Questions,
  Effect.gen(function* questions() {
    const here = yield* Effect.context<IIIWorker>();
    const { toolQuestions } = yield* Operator;
    const asked = <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      effect.pipe(
        Effect.provideContext(here),
        // Swallowed on purpose: a failed call supplies no answer.
        Effect.option
      );
    const key = toolQuestions ? yield* receiptKey : ({ _tag: "none" } as const);
    if (toolQuestions && key._tag !== "key") {
      yield* Effect.logWarning(
        "CONNECT_TOOL_QUESTIONS is set, and no receipt key is here to check an answer with: a service's question is refused"
      );
    }
    return {
      ask: (question, now) => {
        const input = {
          account: question.account,
          choices: question.form.choices,
          done_before: Math.min(question.doneBefore, MOST_DONE),
          expires_at: now + ASKED_FOR,
          function_id: question.function,
          namespace: question.namespace,
          preview: question.form.preview,
          request: question.request,
          request_digest: question.digest,
          service: question.service,
          title: question.form.title,
        };
        const digest = askedDigest(input);
        return asked(call(askQuestion, input, { timeout: ASK_WITHIN })).pipe(
          Effect.map(
            Option.flatMap(({ expires_at: until, number }) =>
              until > now && until <= input.expires_at
                ? Option.some({
                    askedAt: now,
                    number,
                    askedDigest: digest,
                    until,
                  })
                : Option.none()
            )
          )
        );
      },
      over: (numbers) =>
        asked(call(overQuestions, { numbers }, { timeout: ASK_WITHIN })).pipe(
          Effect.map(Option.map(({ over }) => over))
        ),
      ready: Effect.succeed(key._tag === "key"),
      take: Effect.fnUntraced(function* take({
        askedAt,
        number,
        askedDigest: digest,
        until,
      }) {
        const nonce = yield* freshNonce;
        const answer = yield* asked(
          call(takeAnswer, { nonce, number }, { timeout: TAKE_WITHIN })
        );
        if (Option.isNone(answer) || key._tag !== "key") {
          return INVALID;
        }
        const { answered, refused, signature, taken_at, value } = answer.value;
        if (!answered) {
          return refused === "said_no" ? { _tag: "said_no" } : NONE;
        }
        const now = yield* Clock.currentTimeMillis;
        const { expires_at, asked_digest } = answer.value;
        return asked_digest === digest &&
          expires_at !== undefined &&
          expires_at <= until &&
          now < expires_at &&
          value !== undefined &&
          signature !== undefined &&
          taken_at !== undefined &&
          taken_at >= askedAt - CLOCK_SKEW &&
          taken_at <= now + CLOCK_SKEW &&
          taken_at < expires_at &&
          expires_at <= taken_at + CHOICE_LASTS &&
          (yield* signs(
            key.key,
            answerText({
              expires_at,
              nonce,
              number,
              asked_digest: digest,
              taken_at,
              value,
            }),
            signature
          ))
          ? { _tag: "chose", value, until: expires_at }
          : INVALID;
      }),
    };
  })
);

/** Lets go each minute of what waits for no answer any more, for as long as connect runs. */
export const waitingSwept = Layer.effectDiscard(
  Effect.gen(function* waitingSwept() {
    const { over } = yield* Questions;
    const waiting = yield* ToolWaiting;
    yield* waiting
      .sweep(over)
      .pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.forkScoped);
  })
);
