// Settings a person changes in iii while the worker runs: declared once as a Schema, registered
// with iii's configuration worker, read through the Effect context, reloaded on every change and
// whenever the connection comes back. By default the worker never waits for them: it starts on
// the defaults, says so on every invocation's event, and converges once the configuration worker
// answers.
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { EvlogLogger } from "evlog/effect";
import { logoOf } from "service-logos";

import { call, observe } from "./call.ts";
import { settingsForm } from "./console-page.ts";
import { assertFinite, defineFunction } from "./contract.ts";
import type { WireSchema } from "./contract.ts";
import { engineName } from "./engine-name.ts";
import { configChangeId } from "./ids.ts";
import { implement, serve } from "./serve.ts";
import { IIIWorker, InvocationNotes } from "./service.ts";
import {
  changedKeys,
  classify,
  ConfigChange,
  decodeSettings,
  ensureEntry,
  entryId,
  getEntry,
  isUnavailable,
  ReloadResult,
  RETRY,
  settingsFormat,
  SettingsRejected,
  SettingsUnavailable,
} from "./settings-entry.ts";
import { serveModels } from "./settings-models.ts";
import { settingsSources } from "./settings-sources.ts";
import { startSettings } from "./settings-start.ts";
import { Activity, settingsStatus, trackSettings } from "./settings-status.ts";
import type { OperatorSetting } from "./settings-status.ts";
import { asUnit } from "./wide-event.ts";

/**
 * A setting that names a secret held by iii's secrets worker; resolve it with `secrets::resolve`.
 * The grammar is the secrets worker's own (iii 0.27): a name starts with a letter or `_`, then
 * letters, digits, `_`, `.` or `-`, 128 characters at most; the scheme matches in any case, and is
 * spelled out in classes because a pattern with the `i` flag does not reach the JSON Schema.
 */
export const SecretRef = Schema.String.check(
  Schema.isPattern(
    /^(?:[Ss][Ee][Cc][Rr][Ee][Tt]|[Ee][Nn][Vv]):\/\/[A-Za-z_][A-Za-z0-9_.-]{0,127}$/u
  )
).annotate({
  description:
    "A secret by reference: secret://NAME (the vault) or env://NAME, never the value.",
});

/** On every invocation's event until the stored settings have been read once. */
const ON_DEFAULTS = { settings: { defaults: true } };

interface Current<A> {
  readonly ref: SubscriptionRef.SubscriptionRef<A>;
  /** Whether the stored value has been read once since start. */
  readonly loaded: () => boolean;
}

export interface Settings<A> {
  readonly description: string;
  readonly schema: WireSchema<A>;
  /** The current value, decoded. */
  readonly get: Effect.Effect<A, never, Current<A>>;
  /**
   * Whether the stored value has been read once since the worker started. Until then `get` gives
   * the defaults; a worker whose defaults are looser than what a person stored checks this first.
   */
  readonly loaded: Effect.Effect<boolean, never, Current<A>>;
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
 * the worker runs before anyone has set anything; `annotate({ title, description })` labels the form.
 */
export const defineSettings = <A>(spec: {
  readonly description: string;
  readonly schema: WireSchema<A>;
  /** Built console module that registers the form in place of the default script. */
  readonly form?: URL;
  /**
   * Hold the layer, and so the functions served on it, until the stored settings have been read
   * once or this much time has passed. Absent: start on the defaults at once.
   */
  readonly wait?: Duration.Input;
  /** Installation choices shown as set or unset. Their values stay on the host. */
  readonly operator?: readonly OperatorSetting[];
  /** Chat model fields and the label for each field’s empty choice. */
  readonly chatModels?: {
    readonly [Key in keyof A]?: A[Key] extends string ? string : never;
  };
  /** Fields a person must fill before use, even though the worker can start with them empty. */
  readonly requiredForUse?: readonly (keyof A & string)[];
  /** Ordered sections in the form. Fields outside the sections stay visible. */
  readonly sections?: readonly {
    readonly title: string;
    readonly fields: readonly (keyof A & string)[];
  }[];
  /** Fields shown for inspection in ADE, including all their children. */
  readonly readOnlyFields?: readonly (keyof A & string)[];
  /** Name a list item after one of its public fields. */
  readonly itemTitles?: {
    readonly [Key in keyof A]?: A[Key] extends readonly (infer Item)[]
      ? keyof Item & string
      : never;
  };
  /** Explain the consequences of clearing a field before a person saves. */
  readonly emptyWarnings?: Partial<Record<keyof A & string, string>>;
}): Settings<A> => {
  assertFinite("settings", spec.schema);
  declarations += 1;
  const Tag = Context.Service<Current<A>>(
    `iii-effect/Settings/${declarations}`
  );
  const codec = Schema.toCodecJson(spec.schema);
  const layer = Layer.effectContext(
    Effect.gen(function* settingsLayer() {
      const worker = yield* IIIWorker;
      const self = yield* engineName(worker);
      const entry = yield* entryId(worker.name);
      yield* claim(entry);
      const progress = trackSettings(entry, spec.operator);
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
      const schema = settingsFormat(
        spec.schema,
        encodedDefaults,
        spec.requiredForUse,
        spec
      );
      const overrides = settingsSources(self, schema);
      const ref = yield* SubscriptionRef.make(defaults);
      const lock = yield* Semaphore.make(1);
      const scope = yield* Effect.scope;
      // Until the first successful read, every invocation's event says it ran on the defaults.
      const read = yield* Deferred.make<undefined>();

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
          yield* progress.read;
          yield* Deferred.succeed(read, undefined);
          log.set({ settings: { changed } });
          return { changed };
        }).pipe(
          Effect.tapError((failure) =>
            Effect.sync(() => {
              progress.failed(isUnavailable(failure));
            })
          ),
          Semaphore.withPermits(lock, 1)
        );

      const onChange = defineFunction({
        description: `Re-reads ${entry}'s settings when the configuration worker reports a change. Not for agents.`,
        error: Schema.Union([SettingsRejected, SettingsUnavailable]),
        guard: {
          unguarded:
            "It only re-reads this worker's own stored settings, whoever calls it; the rules' own settings reload through it.",
        },
        id: configChangeId(worker.name),
        input: ConfigChange,
        // Only the configuration worker's event calls it, so listings leave it out, as iii's own
        // workers do with theirs.
        internal: true,
        output: ReloadResult,
        takesMore: "The engine adds its own fields to what an observer gets.",
      });
      const unit = (trigger: string) =>
        asUnit(onChange.id, {
          iii: { function: onChange.id, worker: self },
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
          implement(settingsStatus(worker.name), () =>
            Effect.gen(function* readStatus() {
              const sources = yield* overrides;
              return { ...(yield* progress.snapshot), overrides: sources };
            })
          ),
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

      if (spec.chatModels && Object.keys(spec.chatModels).length > 0) {
        yield* Layer.build(serveModels(worker.name));
      }
      yield* settingsForm(worker.name, spec.form);
      const ensure = call(ensureEntry, {
        description: spec.description,
        id: entry,
        initial_value: encodedDefaults,
        metadata: { ui_form: worker.name },
        name: logoOf(worker.name).title,
        schema,
      }).pipe(Effect.mapError((failed) => classify(entry, failed)));
      yield* Effect.forkScoped(
        startSettings({
          ensure,
          entry,
          observeChanges: observe(
            {
              capture: ["input", "caller"],
              filters: { "input.id": { $eq: entry } },
              function_id: "configuration::on-updated",
            },
            onChange
          ),
          readOnce: Deferred.await(read),
          reloadUntilRead,
          scope,
          unitOf: (fields) =>
            asUnit(onChange.id, {
              iii: { function: onChange.id, worker: self },
              ...fields,
            }),
        })
      );
      yield* worker.reconnects.pipe(
        Stream.runForEach(() => reloadUntilRead("reconnect")),
        Effect.forkScoped
      );
      if (spec.wait !== undefined) {
        yield* Deferred.await(read).pipe(
          Effect.timeoutOption(Duration.fromInputUnsafe(spec.wait))
        );
      }
      const loaded = () => Deferred.isDoneUnsafe(read);
      const notes = () => (loaded() ? undefined : ON_DEFAULTS);
      return Context.make(Tag, { loaded, ref }).pipe(
        Context.add(Activity, progress.finished),
        Context.add(InvocationNotes, notes)
      );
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
    loaded: Effect.gen(function* settingsLoaded() {
      const { loaded } = yield* Tag;
      return loaded();
    }),
    of: (value) =>
      Layer.effect(
        Tag,
        SubscriptionRef.make(value).pipe(
          Effect.map((ref) => ({ loaded: () => true, ref }))
        )
      ),
    schema: spec.schema,
  };
};
