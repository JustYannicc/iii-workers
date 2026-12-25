// Search by meaning: passages get vectors from llm-router's router::embed, a batch per
// chat-history::embed call, so each batch is one wide event. The worker drains the backlog in
// the background after an import and when meaning is turned on (Backfill), one drain at a time.
import { Context, Effect, Layer, Ref, Schedule, Stream } from "effect";
import { call, EvlogLogger, implement, failureName } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { embed, MEANING_OFF, MeaningUnavailable } from "./contracts.ts";
import { Index } from "./host.ts";
import { routerEmbed } from "./router.ts";
import { settings } from "./settings.ts";
import type { SettingsValue } from "./settings.ts";

/** What the settings ask for, as stored beside the vectors: a change means a re-embed. */
export const wantedModel = (value: SettingsValue) =>
  `${value.embeddingProvider}/${value.embeddingModel}`;

/** A router failure is retryable; the other meanings need a person or settings change. */
export const shouldRetryMeaningFailure = (
  failure: CallFailed | MeaningUnavailable
) => failure._tag === "CallFailed" || failure.category === "router_failed";

/** router::embed with the provider and model the settings name, its failures as MeaningUnavailable. */
export const embedTexts = (texts: readonly string[], value: SettingsValue) =>
  call(routerEmbed, {
    input: texts,
    ...(value.embeddingModel === "" ? {} : { model: value.embeddingModel }),
    ...(value.embeddingProvider === ""
      ? {}
      : { provider: value.embeddingProvider }),
  }).pipe(
    Effect.mapError(
      (failure: CallFailed) =>
        new MeaningUnavailable({
          category: "router_failed",
          reason: `router::embed failed (${failure.code})`,
        })
    ),
    Effect.flatMap((reply) =>
      reply.embeddings.length === texts.length
        ? Effect.succeed({
            embeddings: reply.embeddings,
            model: `${reply.provider}/${reply.model}`,
          })
        : Effect.fail(
            new MeaningUnavailable({
              category: "vector_count_mismatch",
              reason: `router::embed returned ${reply.embeddings.length} vectors for ${texts.length} texts`,
            })
          )
    )
  );

export const embedLive = implement(embed, () =>
  Effect.gen(function* embedHandler() {
    const log = yield* EvlogLogger;
    const value = yield* settings.get;
    if (!value.meaning) {
      return yield* new MeaningUnavailable({
        category: "meaning_off",
        reason: MEANING_OFF,
      });
    }
    const { store } = yield* Index;
    const wanted = wantedModel(value);
    // Vectors asked for with other settings are made again: everything counts as pending.
    const current = store.currentModel(wanted);
    const batch = store.pending(current, value.embedBatch);
    if (batch.length === 0) {
      const done = { embedded: 0, model: current, remaining: 0 };
      log.set({ embed: done });
      return done;
    }
    const reply = yield* embedTexts(
      batch.map((passage) => passage.text),
      value
    );
    // A new space starts only when the settings ask for one. A router that answers with another
    // model on its own (the provider it picked went away) must not wipe the index batch by batch.
    if (current !== null && reply.model !== current) {
      return yield* new MeaningUnavailable({
        category: "model_mismatch",
        reason: `router::embed answered with ${reply.model} while the index is in ${current}; name the provider and model in the settings to keep one`,
      });
    }
    store.setVectors(
      reply.model,
      wanted,
      batch.map((passage, index) => ({
        rowid: passage.rowid,
        vector: reply.embeddings[index] ?? [],
      }))
    );
    const result = {
      embedded: batch.length,
      model: reply.model,
      remaining: store.remaining(),
    };
    log.set({ embed: result });
    return result;
  })
);

export class Backfill extends Context.Service<
  Backfill,
  {
    /** Drains the backlog in the background; a drain already running goes on to the new work. */
    readonly kick: Effect.Effect<void>;
  }
>()("chat-history/Backfill") {}

export const backfillLive = Layer.effect(
  Backfill,
  Effect.gen(function* startBackfill() {
    const scope = yield* Effect.scope;
    const worker = yield* Effect.context<IIIWorker>();
    const state = yield* Ref.make({ again: false, running: false });
    // One batch after another until none is left. A failing batch is tried again three times,
    // a minute apart and longer, then the drain stops until the next import, settings change or
    // start, and says why; a failure inside a batch is on its wide event too, and status shows
    // what is left.
    const drainOnce = Effect.gen(function* drain() {
      for (;;) {
        const done = yield* call(embed, {}).pipe(
          Effect.retry({
            schedule: Schedule.exponential("1 minute"),
            times: 3,
            // Only the router failing may pass; meaning off, or an answer in another model, stays.
            while: shouldRetryMeaningFailure,
          }),
          Effect.map((reply) => reply.embedded === 0 || reply.remaining === 0),
          Effect.tapError((failure) =>
            Effect.logWarning(
              `chat-history: the backlog stopped after its retries: ${
                failure._tag === "CallFailed"
                  ? failureName(failure)
                  : failure.reason
              }`
            )
          ),
          Effect.orElseSucceed(() => true)
        );
        if (done) {
          return;
        }
      }
    });
    const drain: Effect.Effect<void> = Effect.gen(function* loop() {
      for (;;) {
        yield* drainOnce;
        const more = yield* Ref.modify(state, (now) =>
          now.again
            ? [true, { again: false, running: true }]
            : [false, { again: false, running: false }]
        );
        if (!more) {
          return;
        }
      }
    }).pipe(Effect.provide(worker));
    const kick = Ref.modify(state, (now) =>
      now.running
        ? [false, { again: true, running: true }]
        : [true, { again: false, running: true }]
    ).pipe(
      Effect.flatMap((start) =>
        start ? Effect.asVoid(Effect.forkIn(drain, scope)) : Effect.void
      )
    );
    return { kick };
  })
);

/** Drains whenever meaning is turned on (or the stored settings first say it is). */
export const followSettings = Layer.effectDiscard(
  Effect.gen(function* follow() {
    const { kick } = yield* Backfill;
    yield* settings.changes.pipe(
      Stream.filter((value) => value.meaning),
      Stream.runForEach(() => kick),
      Effect.forkScoped
    );
  })
);
