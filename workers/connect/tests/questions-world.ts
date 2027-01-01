// A test service pauses for a choice. The test controls the answer and when it arrives.
import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { canonicalJson } from "approval-receipt/canonical";
import {
  Cause,
  Clock,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Option,
  Schema,
} from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { afterAll, onTestFinished } from "vitest";

import { callTool } from "../src/contracts.ts";
import { toolReply } from "../src/testing/tool-server.ts";
import type { ToolReply, ToolSeen } from "../src/testing/tool-server.ts";
import { gateFunctions } from "../src/tool-questions.ts";
import { ACCOUNT, world } from "./tool-world.ts";
import type { WorldOptions } from "./tool-world.ts";

const { askQuestion, overQuestions, takeAnswer } = gateFunctions;

export const QUESTION_WORDS =
  "words of the service that only the person may read";
export const RESULT_WORDS = "found words that only the person may read";

const pair = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");
/** A test key for this suite alone. */
export const withKey = () => {
  const previous = process.env.APPROVAL_RECEIPT_KEY_FILE;
  const folder = mkdtempSync(path.join(tmpdir(), "connect-questions-"));
  const file = path.join(folder, "gate.pub");
  afterAll(() => {
    rmSync(folder, { force: true, recursive: true });
    if (previous === undefined) {
      Reflect.deleteProperty(process.env, "APPROVAL_RECEIPT_KEY_FILE");
    } else {
      process.env.APPROVAL_RECEIPT_KEY_FILE = previous;
    }
  });
  writeFileSync(file, pair.publicKey.export({ format: "pem", type: "spki" }));
  process.env.APPROVAL_RECEIPT_KEY_FILE = file;
  return () => {
    process.env.APPROVAL_RECEIPT_KEY_FILE = path.join(folder, "missing.pub");
    onTestFinished(() => {
      process.env.APPROVAL_RECEIPT_KEY_FILE = file;
    });
  };
};

/** The failure of a run as an agent reads it. */
export const failed = <
  A,
  E extends { readonly _tag: string; readonly message: string },
>(
  exit: Exit.Exit<A, E>
): E => {
  assert.ok(Exit.isFailure(exit), "it went through");
  const error = Cause.findErrorOption(exit.cause);
  assert.ok(Option.isSome(error), String(exit.cause));
  return error.value;
};
export const isAsked = (exit: Parameters<typeof failed>[0]) => {
  assert.equal(failed(exit)._tag, "QuestionOpen", failed(exit).message);
};
export const went = <A, E>(exit: Exit.Exit<A, E>): A => {
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

type Asked = typeof askQuestion.input.Type;

// Compute the digest independently from the fields received by the test gate.
const digestFor = (request: Asked) =>
  createHash("sha256")
    .update(
      canonicalJson({
        account: request.account,
        choices: request.choices,
        function_id: request.function_id,
        namespace: request.namespace,
        preview: request.preview,
        request: request.request,
        request_digest: request.request_digest,
        service: request.service,
        title: request.title,
      })
    )
    .digest("hex");

/** The gate: what it was asked, and what the person chose. */
export const gate = () => {
  const asked: (Asked & { readonly number: string })[] = [];
  const chosen = new Map<string, string>();
  const refusing = new Set<string>();
  const taken: string[] = [];
  const tried: string[] = [];
  const replaced = new Set<string>();
  const state = {
    /** The key it signs with is not the deployment's. */
    forged: false,
    legacy: false,
    omitDigest: false,
    otherDigest: false,
    timeOffset: 0,
    expiryOffset: 0,
    duration: 600_000,
    extend: 0,
    reuseNumber: false,
    shortenBy: 0,
    duringTake: Effect.void,
    /** It takes no question. */
    full: false,
    /** Whether the run that asks now is the one the person answered for. */
    rightRun: true,
  };
  const open = (question: Asked) =>
    asked.find(
      (each) =>
        !taken.includes(each.number) &&
        !replaced.has(each.number) &&
        each.function_id === question.function_id &&
        each.account === question.account &&
        each.request_digest === question.request_digest
    );
  const functions = serve(
    implement(askQuestion, (question) =>
      Effect.sync(() => {
        assert.ok(!state.full, "the gate takes no more questions");
        const previous = open(question);
        if (previous !== undefined) {
          if (
            state.reuseNumber ||
            digestFor(previous) === digestFor(question)
          ) {
            return { expires_at: previous.expires_at, number: previous.number };
          }
          replaced.add(previous.number);
          chosen.delete(previous.number);
        }
        const number = `q_${randomBytes(16).toString("hex")}`;
        const expires_at = question.expires_at - state.shortenBy;
        asked.push({ ...question, expires_at, number });
        return { expires_at, number };
      })
    ),
    implement(takeAnswer, ({ nonce, number }) =>
      Effect.gen(function* take() {
        tried.push(number);
        if (refusing.has(number) && state.rightRun) {
          return { answered: false, refused: "said_no" };
        }
        const value = chosen.get(number);
        if (value === undefined || !state.rightRun) {
          return { answered: false, refused: "not_now" };
        }
        chosen.delete(number);
        taken.push(number);
        const question = asked.find((each) => each.number === number);
        assert.ok(question !== undefined);
        const asked_digest = state.otherDigest
          ? "0".repeat(64)
          : digestFor(question);
        const taken_at = (yield* Clock.currentTimeMillis) + state.timeOffset;
        const expires_at =
          Math.min(taken_at + state.duration, question.expires_at) +
          state.extend;
        const answer = { kind: "question", nonce, number, taken_at, value };
        const text = canonicalJson(
          state.legacy
            ? { ...answer, v: 1 }
            : {
                ...answer,
                expires_at,
                asked_digest,
                v: 2,
              }
        );
        yield* state.duringTake;
        const { privateKey } = state.forged ? stranger : pair;
        const result = {
          answered: true,
          expires_at: expires_at + state.expiryOffset,
          signature: sign(null, Buffer.from(text), privateKey).toString(
            "base64"
          ),
          taken_at,
          value,
        };
        return state.omitDigest ? result : { ...result, asked_digest };
      })
    ),
    implement(overQuestions, ({ numbers }) =>
      Effect.succeed({
        over: numbers.filter((each) => taken.includes(each)),
      })
    )
  );
  return {
    /** The person answers the newest question, or the one asked `at` that place. */
    answer: (value: string, at = -1) => {
      const last = asked.at(at);
      assert.ok(last !== undefined, "nothing was asked");
      chosen.set(last.number, value);
    },
    asked,
    functions,
    /** The person says no to the newest question. */
    refuse: () => {
      refusing.add(asked.at(-1)?.number ?? "");
    },
    state,
    taken,
    tried,
  };
};

const isText = Schema.is(Schema.String);
const isJson = Schema.is(Schema.Json);

const Step = Schema.Struct({
  arguments: Schema.Record(Schema.String, Schema.Json),
  fresh: Schema.optionalKey(Schema.Literal(true)),
  reads: Schema.optionalKey(Schema.Literal(true)),
  tool: Schema.String,
});

/** A function of the service's worker: calls one tool after the other, as the kit would. */
export const tidy = defineFunction({
  description: "Goes through its steps.",
  error: callTool.error,
  id: "notes::tidy",
  input: Schema.Struct({
    /** Goes on past a step that fails, as no function should. */
    careless: Schema.optionalKey(Schema.Boolean),
    steps: Schema.Array(Step),
    together: Schema.optionalKey(Schema.Boolean),
    unattended: Schema.optionalKey(Schema.Literal(true)),
  }),
  output: Schema.Array(Schema.Json),
});

const tidyLive = implement(
  tidy,
  ({ careless = false, steps, together = false, ...given }) =>
    Effect.forEach(
      steps,
      (step) => {
        const one = call(callTool, {
          account: ACCOUNT,
          service: "notes",
          ...step,
          ...given,
        }).pipe(
          Effect.map(({ structured }) =>
            isJson(structured) ? structured : null
          ),
          Effect.catchTag("CallFailed", Effect.die)
        );
        return careless ? one.pipe(Effect.orElseSucceed(() => "failed")) : one;
      },
      { concurrency: together ? "unbounded" : 1 }
    )
);

/** The question the service asks about a call: its words, and a state of this question alone. */
export const question = (nth: number, choices?: Record<string, string>) =>
  toolReply.question({
    choices: choices ?? {
      always: "Always allow",
      no: "Don't allow",
      yes: "Allow once",
    },
    message: `**${QUESTION_WORDS}**`,
    state: `state-${nth}`,
    title: "Allow this?",
  });

/** Asks about every call of `send`, and about none it has the answer to. */
export const asksFirst =
  (
    done: string[],
    answers: (call: ToolSeen) => ToolReply = ({ arguments: { id = "" } }) =>
      toolReply.answers({ id })
  ) =>
  (seen: ToolSeen, nth: number): ToolReply => {
    if (seen.tool === "send" && seen.answered === undefined) {
      return question(nth);
    }
    const { id = null } = seen.arguments;
    done.push(isText(id) ? id : "");
    return answers(seen);
  };

export const send = (id: string) => ({ arguments: { id }, tool: "send" });

/** A world with the service, the gate and the function, for as long as the test runs. */
export const asking = (
  options: WorldOptions = {},
  guard: ReturnType<typeof gate> = gate()
) => {
  const made = world({
    questions: true,
    ...options,
    functions: Layer.merge(serve(tidyLive), guard.functions),
  });
  const engine = ManagedRuntime.make(made.layer);
  onTestFinished(async () => {
    await engine.dispose();
  });
  const run = async (
    steps: readonly (typeof Step.Type)[],
    given: Omit<typeof tidy.input.Type, "steps"> = {},
    /** The connection it is called over: another one after its caller started again. */
    connection = "a-connection"
  ) => {
    const called = call(
      tidy,
      { ...given, steps },
      { metadata: { __test_connection: connection } }
    );
    const { tracer } = options;
    return await engine.runPromiseExit(
      tracer === undefined ? called : called.pipe(Effect.withTracer(tracer))
    );
  };
  return { ...made, engine, gate: guard, run };
};
