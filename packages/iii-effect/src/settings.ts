// Settings a person changes in iii while the worker runs: declared once as a Schema, registered
// with iii's configuration worker, read through the Effect context, reloaded on every change and
// whenever the connection comes back. The worker never waits for them: it starts on the defaults
// and converges once the configuration worker answers.
import {
  Context,
  Effect,
  Layer,
  Schema,
  Schedule,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { EvlogLogger } from "evlog/effect";

import { call, observe } from "./call.ts";
import { assertFinite, defineFunction } from "./contract.ts";
import type { WireSchema } from "./contract.ts";
import { implement, serve } from "./serve.ts";
import { IIIWorker } from "./service.ts";
import {
  changedKeys,
  classify,
  ConfigChange,
  decodeSettings,
  ensureEntry,
  entryId,
  getEntry,
  ReloadResult,
  settingsFormat,
  SettingsRejected,
  SettingsUnavailable,
} from "./settings-entry.ts";
import { asUnit } from "./wide-event.ts";

/** A setting that names a secret held by iii's secrets worker; resolve it with `secrets::resolve`. */
export const SecretRef = Schema.String.check(
  Schema.isPattern(/^(?:secret|env):\/\/[A-Za-z0-9_]+$/u)
).annotate({
  description:
    "A secret by reference: secret://NAME (the vault) or env://NAME, never the value.",
});

// While the configuration worker is away, how often to ask again.
const RETRY = Schedule.spaced("2 seconds");

const isUnavailable = (failure: unknown) =>
  failure instanceof SettingsUnavailable;

interface Current<A> {
  readonly ref: SubscriptionRef.SubscriptionRef<A>;
}

export interface Settings<A> {
  readonly description: string;
  readonly schema: WireSchema<A>;
  /** The current value, decoded. */
  readonly get: Effect.Effect<A, never, Current<A>>;
  /** The current value, then every accepted change. */
  readonly changes: Stream.Stream<A, never, Current<A>>;
  /**
   * Registers the entry, reads the stored value, and reloads it on every change and reconnect
   * for as long as the layer lives. Starts on the defaults without waiting for the engine.
   */
  readonly layer: Layer.Layer<Current<A>, never, IIIWorker>;
  /** Fixed settings without an engine, for tests. */
  readonly of: (value: A) => Layer.Layer<Current<A>>;
}

// One settings declaration per worker: the entry is the worker's, so a second would fight it.
const claimed = new Set<string>();
const claim = (entry: string) =>
  Effect.acquireRelease(
    Effect.suspend(() =>
      claimed.has(entry)
        ? Effect.die(
            new Error(
              `${entry} declares settings twice: a worker has one defineSettings, with every setting in its schema`
            )
          )
        : Effect.sync(() => claimed.add(entry))
    ),
    () => Effect.sync(() => claimed.delete(entry))
  );

let declarations = 0;

/**
 * Declare a worker's settings. Every field needs a decoding default (`withDecodingDefaultKey`) so
 * the worker runs before anyone has set anything; `annotate({ description })` labels the form.
 */
export const defineSettings = <A>(spec: {
  readonly description: string;
  readonly schema: WireSchema<A>;
}): Settings<A> => {
  assertFinite("settings", spec.schema);
  declarations += 1;
  const Tag = Context.Service<Current<A>>(
    `iii-effect/Settings/${declarations}`
  );
  const codec = Schema.toCodecJson(spec.schema);
  const layer = Layer.effect(
    Tag,
    Effect.gen(function* settingsLayer() {
      const worker = yield* IIIWorker;
      const entry = yield* entryId(worker.name);
      yield* claim(entry);
      const defaults = yield* decodeSettings(spec.schema, entry, {}).pipe(
        Effect.catch((error) =>
          Effect.die(
            new Error(`every setting needs a default: ${error.reason}`)
          )
        )
      );
      const encodedDefaults = yield* Schema.encodeEffect(codec)(defaults).pipe(
        Effect.orDie
      );
      const ref = yield* SubscriptionRef.make(defaults);
      const lock = yield* Semaphore.make(1);
      const scope = yield* Effect.scope;

      // One read, under the lock so overlapping reloads end on the latest value. The event gets
      // which settings changed, never their values.
      const reload = (fields: Record<string, unknown>) =>
        Effect.gen(function* reloadSettings() {
          const log = yield* EvlogLogger;
          log.set({ settings: { entry, ...fields } });
          const stored = yield* call(getEntry, { id: entry, raw: true }).pipe(
            Effect.mapError((failed) => classify(entry, failed))
          );
          const value = yield* decodeSettings(spec.schema, entry, stored.value);
          const before = yield* SubscriptionRef.get(ref);
          const changed = changedKeys(
            yield* Schema.encodeEffect(codec)(before).pipe(Effect.orDie),
            yield* Schema.encodeEffect(codec)(value).pipe(Effect.orDie)
          );
          if (changed.length > 0) {
            yield* SubscriptionRef.set(ref, value);
          }
          log.set({ settings: { changed } });
          return { changed };
        }).pipe(Semaphore.withPermits(lock, 1));

      const onChange = defineFunction({
        description: `Re-reads ${entry}'s settings when the configuration worker reports a change. Not for agents.`,
        error: Schema.Union([SettingsRejected, SettingsUnavailable]),
        id: `${worker.name}::on-config-change`,
        input: ConfigChange,
        output: ReloadResult,
      });
      const unit = (trigger: string) =>
        asUnit(onChange.id, {
          iii: { function: onChange.id, worker: worker.name },
          settings: { trigger },
        });
      // Outside any invocation: one wide event per trigger, trying again while unreachable.
      const reloadUntilRead = (trigger: string) =>
        reload({}).pipe(
          Effect.retry({ schedule: RETRY, while: isUnavailable }),
          unit(trigger),
          Effect.ignore
        );

      yield* Layer.build(
        serve(
          implement(onChange, (notice) =>
            reload({
              change: {
                at: notice.started_at_ms,
                caller: notice.caller,
                event: notice.input?.event_type,
                invocation: notice.invocation_id,
              },
            }).pipe(
              Effect.tapError((error) =>
                isUnavailable(error)
                  ? Effect.forkIn(reloadUntilRead("retry"), scope)
                  : Effect.void
              )
            )
          )
        )
      );

      const ensure = call(ensureEntry, {
        description: spec.description,
        id: entry,
        initial_value: encodedDefaults,
        name: worker.name,
        schema: settingsFormat(spec.schema, encodedDefaults),
      }).pipe(Effect.mapError((failed) => classify(entry, failed)));
      const start = Effect.gen(function* startSettings() {
        // Said once, in its own event, when the first attempt cannot reach the entry: the worker
        // runs on the defaults until it can.
        let told = false;
        const tellOnce = (error: SettingsRejected | SettingsUnavailable) =>
          told
            ? Effect.void
            : Effect.fail(error).pipe(
                asUnit(onChange.id, {
                  iii: { function: onChange.id, worker: worker.name },
                  settings: { defaults: true, entry, trigger: "start" },
                }),
                Effect.ignore,
                Effect.ensuring(
                  Effect.sync(() => {
                    told = true;
                  })
                )
              );
        yield* ensure.pipe(
          Effect.tapError(tellOnce),
          Effect.retry({ schedule: RETRY, while: isUnavailable }),
          Effect.ignore
        );
        yield* observe(
          {
            capture: ["input", "caller"],
            filters: { "input.id": { $eq: entry } },
            function_id: "configuration::on-updated",
          },
          onChange
        ).pipe(Effect.retry(RETRY));
        yield* reloadUntilRead("start");
      });
      yield* Effect.forkScoped(start);
      yield* worker.reconnects.pipe(
        Stream.runForEach(() => reloadUntilRead("reconnect")),
        Effect.forkScoped
      );
      return { ref };
    })
  );
  const current = Effect.gen(function* currentSettings() {
    const { ref } = yield* Tag;
    return ref;
  });
  return {
    changes: Stream.unwrap(current.pipe(Effect.map(SubscriptionRef.changes))),
    description: spec.description,
    get: current.pipe(Effect.flatMap(SubscriptionRef.get)),
    layer,
    of: (value) =>
      Layer.effect(
        Tag,
        SubscriptionRef.make(value).pipe(Effect.map((ref) => ({ ref })))
      ),
    schema: spec.schema,
  };
};
