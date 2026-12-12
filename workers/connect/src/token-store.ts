/* oxlint-disable max-classes-per-file -- the store and the one way it fails. */
// Where sign-ins are kept. Everything connect needs from a secret store is here: read a value,
// write one only if the stored value is still the one that was read, delete one, and be told
// when one changes. It is iii's secrets worker; the interface exists so tests can stand in for it.
// Service workers never see this store: they call connect::request, which adds the token.
import {
  Context,
  Effect,
  Layer,
  Option,
  PubSub,
  Redacted,
  Schema,
  Stream,
} from "effect";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  observe,
  serve,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import manifest from "../package.json" with { type: "json" };
import { storeChanged } from "./contracts.ts";

export class TokenStoreFailed extends Schema.TaggedError<TokenStoreFailed>()(
  "TokenStoreFailed",
  { operation: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `the token store could not ${this.operation}: ${this.reason}`;
  }
}

export interface TokenStoreShape {
  /** The value stored under `name`, or none. */
  readonly read: (
    name: string
  ) => Effect.Effect<Option.Option<Redacted.Redacted>, TokenStoreFailed>;
  /**
   * Store `value` under `name` only if the stored value still equals `expected` (none: only if
   * nothing is stored). Answers whether it was written, so two writers cannot overwrite each
   * other's rotated token unknowingly.
   */
  readonly write: (
    name: string,
    value: Redacted.Redacted,
    expected: Option.Option<Redacted.Redacted>,
    /** Workers besides connect that may read it, such as a stock worker it is delivered to. */
    readers?: readonly string[]
  ) => Effect.Effect<boolean, TokenStoreFailed>;
  readonly remove: (name: string) => Effect.Effect<void, TokenStoreFailed>;
  /** The names whose value changed, whoever changed it. Never a value. */
  readonly changes: Stream.Stream<string>;
}

export class TokenStore extends Context.Service<TokenStore, TokenStoreShape>()(
  "connect/TokenStore"
) {}

const PREFIX = "connect.";
// The only reader of each sign-in: this worker, by the name the engine knows it under.
const WORKER = manifest.name;

/** The name a sign-in is stored under. */
export const tokenName = (service: string, account: string): string =>
  `${PREFIX}${service}.${account}`;

/** The service and account a stored name belongs to, when it is a sign-in's. */
export const accountOf = (
  name: string
): { readonly service: string; readonly account: string } | undefined => {
  const [service, account, ...rest] = name.startsWith(PREFIX)
    ? name.slice(PREFIX.length).split(".")
    : [];
  return service !== undefined && account !== undefined && rest.length === 0
    ? { account, service }
    : undefined;
};

/**
 * The stored name a `secret://NAME` reference to a key or client secret points at. Never a
 * sign-in: one service's key cannot be another account's stored grant.
 */
export const keyName = (reference: string | undefined): string | undefined => {
  const name = reference?.replace(/^secret:\/\//u, "");
  return name === undefined ||
    name === "" ||
    name === reference ||
    name.startsWith(PREFIX)
    ? undefined
    : name;
};

/** The reference to a stored name, the inverse of `keyName`. */
export const secretRef = (name: string): string => `secret://${name}`;

// iii's secrets worker (0.2): reading is `resolveSecret`; these are the two writes, and the
// change event is `storeChanged` in the contracts.
const compareAndSet = defineFunction({
  description: "Replace a secret if its value matches expected.",
  id: "secrets::compare-and-set",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    expected: Schema.NullOr(Schema.String),
    name: Schema.String,
    value: Schema.String,
  }),
  output: Schema.Struct({ swapped: Schema.Boolean }),
});
const remove = defineFunction({
  description: "Delete a secret.",
  id: "secrets::delete",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});
const failed = (operation: string) => (failure: { readonly message: string }) =>
  new TokenStoreFailed({ operation, reason: failure.message });

/** Sign-ins in iii's secrets worker, readable by this worker only. */
export const engineTokenStore: Layer.Layer<TokenStore, never, IIIWorker> =
  Layer.effect(
    TokenStore,
    Effect.gen(function* engineStore() {
      const provide = Effect.provideContext(yield* Effect.context<IIIWorker>());
      const changed = yield* PubSub.unbounded<string>();
      const scope = yield* Effect.scope;
      yield* Layer.buildWithScope(
        serve(
          implement(storeChanged, ({ input }) =>
            Effect.gen(function* storeChangedHandler() {
              const log = yield* EvlogLogger;
              log.set({ connect: { changed: input.name } });
              yield* PubSub.publish(changed, input.name);
              return {};
            })
          )
        ),
        scope
      );
      // Every name, not only sign-ins: an account that is a key points at a name of its own.
      yield* observe(
        { capture: ["input"], function_id: "secrets::on-changed" },
        storeChanged
      ).pipe(Effect.orDie);
      return TokenStore.of({
        changes: Stream.fromPubSub(changed),
        read: (name) =>
          resolveSecret(secretRef(name)).pipe(
            Effect.map(Option.some),
            Effect.catchIf(
              (failure) => failure.code === "SECRET_NOT_FOUND",
              () => Effect.succeed(Option.none<Redacted.Redacted>())
            ),
            Effect.mapError(failed("read a sign-in")),
            provide
          ),
        remove: (name) =>
          call(remove, { name }).pipe(
            Effect.asVoid,
            Effect.mapError(failed("delete a sign-in")),
            provide
          ),
        write: (name, value, expected, readers = []) =>
          call(compareAndSet, {
            consumers: [WORKER, ...readers],
            expected: expected.pipe(
              Option.map(Redacted.value),
              Option.getOrNull
            ),
            name,
            value: Redacted.value(value),
          }).pipe(
            Effect.map(({ swapped }) => swapped),
            Effect.mapError(failed("save a sign-in")),
            provide
          ),
      });
    })
  );
