// This worker as the model of its runs: llm-router asks `provider::apps::stream` for the next
// message of a run's conversation, and the answer is worked out from the definition and what the
// steps answered so far. No model is asked and nothing is spent.
import { Clock, Effect, Layer, Option, Queue, Schedule, Schema } from "effect";
import {
  call,
  callerIs,
  EvlogLogger,
  implement,
  observe,
  serve,
} from "iii-effect";
import { IIIOutputStream } from "iii-effect-adapters/router-wire";
import { defineFunction } from "iii-effect/contract";
import type { CallFailed } from "iii-effect/contract";

import { MODEL, PROVIDER } from "./harness.ts";
import { nextOf } from "./next.ts";
import { finish, messagesOf, runOfChat } from "./runs.ts";
import { Store } from "./store.ts";
import type { Run } from "./store.ts";
import { readRun } from "./transcript.ts";

const ROUTER = "llm-router";

export const stream = defineFunction({
  description:
    "Answers the next step of a running automation as a model's message. llm-router calls it.",
  id: `provider::${PROVIDER}::stream`,
  input: Schema.Struct({
    model: Schema.String,
    session_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
    writer_ref: IIIOutputStream,
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ ok: Schema.Boolean }),
});

export const onRouterReady = defineFunction({
  description:
    "Declares this worker to llm-router again, each time the router starts.",
  id: `provider::${PROVIDER}::on_router_ready`,
  input: Schema.Unknown,
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ ok: Schema.Boolean }),
});

/** What the run's conversation gets next. */
export type Said =
  | {
      readonly kind: "call";
      readonly id: string;
      readonly title: string;
      readonly function: string;
      readonly payload: Schema.Json;
    }
  | { readonly kind: "end"; readonly text: string }
  | {
      readonly kind: "error";
      readonly text: string;
      /** Whether the router should ask again. */
      readonly again: boolean;
    };

/** One frame of a model's stream, as llm-router reads it. */
export const frameOf = (said: Said, model: string, timestamp: number) => {
  const base = {
    model,
    provider: PROVIDER,
    role: "assistant",
    timestamp,
    usage: { cost_usd: 0, input: 0, output: 0 },
  };
  if (said.kind === "call") {
    const content = [
      {
        arguments: {
          description: said.title,
          function: said.function,
          payload: said.payload,
        },
        function_id: "agent_call",
        id: said.id,
        type: "function_call",
      },
    ];
    return {
      message: { ...base, content, stop_reason: "function_call" },
      type: "done",
    };
  }
  const content = [{ text: said.text, type: "text" }];
  return said.kind === "end"
    ? { message: { ...base, content, stop_reason: "end" }, type: "done" }
    : {
        error: {
          ...base,
          content,
          error_kind: said.again ? "transient" : "permanent",
          error_message: said.text,
          stop_reason: "error",
        },
        type: "error",
      };
};

const stepOf = (run: Run, chat: string) =>
  Effect.gen(function* nextStep() {
    const { results, waiting } = readRun(yield* messagesOf(chat));
    if (waiting) {
      return {
        kind: "end",
        text: "This run goes on once the question above is answered.",
      } satisfies Said;
    }
    const next = nextOf(run.steps, run.event, results);
    if (next.kind === "call") {
      return {
        function: next.function,
        id: next.callId,
        kind: "call",
        payload: next.payload,
        title: next.title,
      } satisfies Said;
    }
    if (next.kind === "done") {
      yield* finish(run);
      return { kind: "end", text: "Done." } satisfies Said;
    }
    const why = `${next.title}: ${next.why}`;
    yield* finish(run, why);
    return { again: false, kind: "error", text: why } satisfies Said;
  });

const say = (
  chat: string | undefined
): Effect.Effect<
  Said,
  CallFailed,
  Effect.Services<ReturnType<typeof stepOf>>
> =>
  Effect.gen(function* sayNext() {
    const named = chat === undefined ? undefined : runOfChat(chat);
    const found =
      named === undefined
        ? Option.none<Run>()
        : yield* (yield* Store).run(named.automation, named.id);
    if (chat === undefined || Option.isNone(found)) {
      return {
        again: false,
        kind: "error",
        text: "This is not a model to talk to: it only runs saved automations.",
      };
    }
    return yield* stepOf(found.value, chat);
  });

export const streamLive = implement(stream, (input) =>
  Effect.gen(function* streamNext() {
    const log = yield* EvlogLogger;
    if (!(yield* callerIs((worker) => worker === ROUTER))) {
      log.set({ automation: { refused: "only llm-router asks" } });
      return { ok: false };
    }
    const said = yield* say(input.session_id ?? undefined).pipe(
      Effect.catchTag("CallFailed", (failed) =>
        Effect.succeed<Said>({
          again: true,
          kind: "error",
          text: `The run could not be read (${failed.code}).`,
        })
      )
    );
    log.set({
      automation: { chat: input.session_id ?? "", says: said.kind },
    });
    const frame = frameOf(said, input.model, yield* Clock.currentTimeMillis);
    // A reader that left is the router's to deal with: it asks again, and gets the same step.
    yield* Effect.tryPromise(async () => {
      await input.writer_ref.send(frame);
      await input.writer_ref.close();
    }).pipe(
      Effect.catch(() =>
        Effect.sync(() => {
          log.set({ automation: { unread: true } });
        })
      )
    );
    return { ok: true };
  })
);

export const routerRegister = defineFunction({
  description: "Declares a provider to llm-router.",
  id: "router::provider::register",
  input: Schema.Struct({
    display_name: Schema.String,
    id: Schema.String,
    locality: Schema.Literal("local"),
    models: Schema.Array(
      Schema.Struct({
        context_window: Schema.Int,
        display_name: Schema.String,
        id: Schema.String,
        max_output_tokens: Schema.Int,
        provider: Schema.String,
        supports_thinking: Schema.Boolean,
        supports_vision: Schema.Boolean,
      })
    ),
    token: Schema.optionalKey(Schema.String),
    worker_id: Schema.String,
  }),
  output: Schema.Struct({
    registration_token: Schema.optionalKey(Schema.String),
  }),
});

const declare = Effect.gen(function* declareOnce() {
  const store = yield* Store;
  const kept = Option.getOrUndefined(yield* store.token);
  const declaration = {
    // Without a key and without saying so, it counts as not set up: model pickers leave it out.
    display_name: "Automations",
    id: PROVIDER,
    locality: "local",
    models: [
      {
        // Large, so the harness never shortens a run's conversation.
        context_window: 100_000_000,
        display_name: "Saved automation",
        id: MODEL,
        max_output_tokens: 100_000,
        provider: PROVIDER,
        supports_thinking: false,
        supports_vision: false,
      },
    ],
    worker_id: PROVIDER,
  } as const;
  const answer = yield* call(
    routerRegister,
    kept === undefined ? declaration : { ...declaration, token: kept },
    { timeout: "15 seconds" }
  );
  const token = answer.registration_token;
  if (token !== undefined && token !== kept) {
    yield* store.keepToken(token);
  }
});

/** Declares at start and on every start of the router, trying until it is taken. */
const link = Layer.effectDiscard(
  Effect.gen(function* linkRouter() {
    const asked = yield* Queue.sliding<"declare">(1);
    yield* Layer.build(
      serve(
        implement(onRouterReady, () =>
          Queue.offer(asked, "declare").pipe(Effect.as({ ok: true }))
        )
      )
    );
    yield* Queue.offer(asked, "declare");
    yield* Queue.take(asked).pipe(
      Effect.andThen(
        declare.pipe(
          Effect.tapError((failed) =>
            Effect.logWarning(
              `llm-router did not take the declaration (${failed.code})`
            )
          ),
          Effect.retry(
            Schedule.min([
              Schedule.exponential("500 millis"),
              Schedule.spaced("10 seconds"),
            ])
          )
        )
      ),
      Effect.forever,
      Effect.forkScoped
    );
    yield* observe(
      { capture: ["output"], function_id: "router::on-ready" },
      onRouterReady
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("router::on-ready is not observed", cause)
      ),
      Effect.forkScoped
    );
  })
);

export const providing = Layer.merge(serve(streamLive), link);
