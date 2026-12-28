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
  Queue,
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
import {
  managerTokenField,
  presentManagerToken,
} from "iii-effect-adapters/secrets-manager";

import manifest from "../package.json" with { type: "json" };
import { secretsList } from "./callees.ts";
import { storeChanged } from "./contracts.ts";
import { fromSaid, tokenStoreFailed } from "./failures.ts";
import { say, sayingOf } from "./said.ts";
import { isCopyName } from "./secret-names.ts";
import type { StoreOperation, TokenStoreFailed } from "./token-store-failed.ts";

/** A stored name and who besides connect may read it. */
export interface StoredReaders {
  readonly name: string;
  readonly readers: readonly string[];
}

/** What tells one stored secret from another of the same name, without its value. */
export interface StoredMark {
  readonly created_at: string;
  readonly fingerprint: string;
}

export interface TokenStoreShape extends StoreOperations {
  /** The first successful read after a failed read, coalesced while a round is running. */
  readonly resumed: Effect.Effect<void>;
  /** A fresh check of the configured store also confirms it is answering. */
  readonly answered: Effect.Effect<void>;
}

interface StoreOperations {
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
    /**
     * Workers besides connect that may read a new secret, such as a stock worker it is delivered to.
     * One already stored keeps the readers it has, whatever is named here (iii's secrets worker
     * preserves them): readBy sets those.
     */
    readers?: readonly string[]
  ) => Effect.Effect<boolean, TokenStoreFailed>;
  readonly remove: (name: string) => Effect.Effect<void, TokenStoreFailed>;
  /**
   * Whether connect is the one worker named to read the secret under `name`: false when nothing is
   * stored there, when no reader is named (iii's secrets worker, 0.2.4, then lets nobody read it,
   * connect included), or when another may too.
   */
  readonly soleReader: (
    name: string
  ) => Effect.Effect<boolean, TokenStoreFailed>;
  /**
   * Whether connect may read what is stored under `name`, from the store's metadata alone and never
   * its value: readable (connect is among its consumers), forbidden (it is kept for other workers
   * only, which a read would answer SECRET_FORBIDDEN), or absent. A store that cannot answer, a
   * timeout or a backend away, is a TokenStoreFailed: it could not say.
   */
  readonly access: (
    name: string
  ) => Effect.Effect<"readable" | "forbidden" | "absent", TokenStoreFailed>;
  /** Who besides connect may read the secret stored under `name`, or none when nothing is. */
  readonly readersOf: (
    name: string
  ) => Effect.Effect<Option.Option<readonly string[]>, TokenStoreFailed>;
  /**
   * Sets who besides connect may read the secret stored under `name`, exactly, taking off anyone
   * else: false when nothing is stored under it.
   */
  readonly setReaders: (
    name: string,
    readers: readonly string[]
  ) => Effect.Effect<boolean, TokenStoreFailed>;
  /**
   * Leaves `reader` as the one worker that may read the secret stored under `name`, connect not
   * among them: false when nothing is stored under it.
   */
  readonly handOver: (
    name: string,
    reader: string
  ) => Effect.Effect<boolean, TokenStoreFailed>;
  /** Which secret is stored under `name`: another one made there since has another mark. */
  readonly markOf: (
    name: string
  ) => Effect.Effect<Option.Option<StoredMark>, TokenStoreFailed>;
  /** The stored names that start with `prefix`, with who besides connect may read each. */
  readonly readersUnder: (
    prefix: string
  ) => Effect.Effect<readonly StoredReaders[], TokenStoreFailed>;
  /** The names whose value changed, whoever changed it. Never a value. */
  readonly changes: Stream.Stream<string>;
}

export class TokenStore extends Context.Service<TokenStore, TokenStoreShape>()(
  "connect/TokenStore"
) {}

export const deniedRead = (failure: TokenStoreFailed) =>
  sayingOf(fromSaid(failure)).id === "token-store.read-denied";

const watchReads = Effect.fnUntraced(function* watchReads(
  store: StoreOperations
) {
  const answers = yield* Queue.dropping<undefined>(1);
  let silent = false;
  const answered = Effect.suspend(() => {
    if (!silent) {
      return Effect.void;
    }
    silent = false;
    return Queue.offer(answers, undefined).pipe(Effect.asVoid);
  });
  return TokenStore.of({
    ...store,
    answered,
    resumed: Queue.take(answers),
    read: (name) =>
      store.read(name).pipe(
        Effect.tapError((failure) =>
          Effect.sync(() => {
            if (!deniedRead(failure)) {
              silent = true;
            }
          })
        ),
        // An absent name can be answered from metadata while the backend is down.
        Effect.tap((value) => (Option.isSome(value) ? answered : Effect.void))
      ),
  });
});

export const tokenStoreLayer = (store: StoreOperations) =>
  Layer.effect(TokenStore, watchReads(store));

const PREFIX = "connect.";
// The only reader of each sign-in: this worker, by the name the engine knows it under.
/** connect's own name, as a reader of the secrets it keeps. */
export const WORKER = manifest.name;

/**
 * Whether connect may read a secret, from what secrets::get answered for it: null is absent;
 * connect among its consumers is readable; any other list, an empty one included (the stock
 * worker then lets nobody read it), is forbidden.
 */
export const accessOf = (
  found: { readonly consumers: readonly string[] } | null
): "readable" | "forbidden" | "absent" => {
  if (found === null) {
    return "absent";
  }
  return found.consumers.includes(WORKER) ? "readable" : "forbidden";
};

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
 * sign-in: one service's key cannot be another account's stored grant. Nor a copy of a vault's key,
 * which is another worker's.
 */
export const keyName = (reference: string | undefined): string | undefined => {
  const name = reference?.replace(/^secret:\/\//u, "");
  return name === undefined ||
    name === "" ||
    name === reference ||
    name.startsWith(PREFIX) ||
    isCopyName(name)
    ? undefined
    : name;
};

/** The reference to a stored name, the inverse of `keyName`. */
export const secretRef = (name: string): string => `secret://${name}`;

// iii's secrets worker (0.2): reading is `resolveSecret`; these are the writes, and the change
// event is `storeChanged` in the contracts. Each takes the manager token, sent only to a secrets
// worker that announces one: an older one refuses a compare-and-set with a field it does not know.
const compareAndSet = defineFunction({
  description: "Replace a secret if its value matches expected.",
  id: "secrets::compare-and-set",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    expected: Schema.NullOr(Schema.String),
    name: Schema.String,
    value: Schema.String,
    ...managerTokenField,
  }),
  output: Schema.Struct({ swapped: Schema.Boolean }),
});
const remove = defineFunction({
  description: "Delete a secret.",
  id: "secrets::delete",
  input: Schema.Struct({ name: Schema.String, ...managerTokenField }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});
const getSecret = defineFunction({
  description: "A secret's description: its readers, never its value.",
  id: "secrets::get",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.NullOr(
    Schema.Struct({ consumers: Schema.Array(Schema.String) })
  ),
});
/** The same function, for what it says of the secret itself. */
const getMark = defineFunction({
  description: "A secret's description: when it was made and its fingerprint.",
  id: "secrets::get",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.NullOr(
    Schema.Struct({ created_at: Schema.String, fingerprint: Schema.String })
  ),
});
const access = defineFunction({
  description: "Replace a secret's consumers.",
  id: "secrets::access",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    name: Schema.String,
    store: Schema.Literal("vault"),
    ...managerTokenField,
  }),
  output: Schema.Struct({ consumers: Schema.Array(Schema.String) }),
});
/** Who besides connect may read a secret, from its consumers. */
const othersThan = (consumers: readonly string[]) =>
  consumers.filter((consumer) => consumer !== WORKER);
// The call failure's own message is the secrets worker's text, which may pass on its backend's, so
// only the fact is kept.
const failed = (operation: StoreOperation) => () =>
  tokenStoreFailed(operation, say("token-store.no-answer"));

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
              // A copy is named after an item of the person's vault, and nothing here keeps one's
              // value: its name goes no further, neither on the wide event nor to who listens.
              if (isCopyName(input.name)) {
                log.set({ connect: { vault_copy_changed: true } });
                return {};
              }
              log.set({ connect: { changed: input.name } });
              yield* PubSub.publish(changed, input.name);
              return {};
            })
          )
        ),
        scope
      );
      // iii's secrets worker refuses a name nothing is stored under: that is false here.
      const readableBy = (name: string, consumers: readonly string[]) =>
        presentManagerToken.pipe(
          Effect.flatMap((token) =>
            call(access, { consumers, name, store: "vault", ...token })
          ),
          Effect.as(true),
          Effect.catchIf(
            (failure) => failure.code === "SECRET_NOT_FOUND",
            () => Effect.succeed(false)
          ),
          Effect.mapError(failed("set who may read a secret")),
          provide
        );
      // Every name, not only sign-ins: an account that is a key points at a name of its own.
      yield* observe(
        { capture: ["input"], function_id: "secrets::on-changed" },
        storeChanged
      ).pipe(Effect.orDie);
      return yield* watchReads({
        changes: Stream.fromPubSub(changed),
        read: (name) =>
          resolveSecret(secretRef(name)).pipe(
            Effect.map(Option.some),
            Effect.catchIf(
              (failure) => failure.code === "SECRET_NOT_FOUND",
              () => Effect.succeed(Option.none<Redacted.Redacted>())
            ),
            Effect.mapError(({ code }) =>
              code === "SECRET_FORBIDDEN" ||
              code === "INVALID_REFERENCE" ||
              code === "FORBIDDEN"
                ? tokenStoreFailed(
                    "read a sign-in",
                    say("token-store.read-denied")
                  )
                : failed("read a sign-in")()
            ),
            provide
          ),
        // secrets::get answers a secret's consumers, or null, without its value and without
        // making connect its last resolver (as the stock secrets worker answered on a scratch
        // engine: tests/fixtures/secrets-get-answers.json).
        access: (name) =>
          call(getSecret, { name }).pipe(
            Effect.map((found) => accessOf(found)),
            Effect.mapError(failed("read who may read a secret")),
            provide
          ),
        readersOf: (name) =>
          call(getSecret, { name }).pipe(
            Effect.map((found) =>
              Option.fromNullishOr(found).pipe(
                Option.map(({ consumers }) => othersThan(consumers))
              )
            ),
            Effect.mapError(failed("read who may read a secret")),
            provide
          ),
        soleReader: (name) =>
          call(getSecret, { name }).pipe(
            Effect.map(
              (found) =>
                found !== null &&
                found.consumers.length === 1 &&
                found.consumers[0] === WORKER
            ),
            Effect.mapError(failed("read who may read a secret")),
            provide
          ),
        readersUnder: (prefix) =>
          call(secretsList, {}).pipe(
            Effect.map(({ secrets }) =>
              secrets.flatMap(({ consumers, name }) =>
                name.startsWith(prefix)
                  ? [{ name, readers: othersThan(consumers) }]
                  : []
              )
            ),
            Effect.mapError(failed("list who may read the secrets")),
            provide
          ),
        remove: (name) =>
          presentManagerToken.pipe(
            Effect.flatMap((token) => call(remove, { name, ...token })),
            Effect.asVoid,
            Effect.mapError(failed("delete a sign-in")),
            provide
          ),
        setReaders: (name, readers) => readableBy(name, [WORKER, ...readers]),
        handOver: (name, reader) => readableBy(name, [reader]),
        markOf: (name) =>
          call(getMark, { name }).pipe(
            Effect.map(Option.fromNullishOr),
            Effect.mapError(failed("read who may read a secret")),
            provide
          ),
        // A new secret takes the token even with no other reader: created without it, it is recorded
        // as connect's own, and nobody can add a reader later. So does any write that names other
        // readers, which is refused without it when the secret is gone by then, not just unswapped.
        // A renewal takes no more than being one of the secret's readers.
        write: (name, value, expected, readers = []) =>
          (Option.isNone(expected) || readers.length > 0
            ? presentManagerToken
            : Effect.succeed({})
          ).pipe(
            Effect.flatMap((token) =>
              call(compareAndSet, {
                consumers: [WORKER, ...readers],
                expected: expected.pipe(
                  Option.map(Redacted.value),
                  Option.getOrNull
                ),
                name,
                value: Redacted.value(value),
                ...token,
              })
            ),
            Effect.map(({ swapped }) => swapped),
            Effect.mapError(failed("save a sign-in")),
            provide
          ),
      });
    })
  );

/** Sets who besides connect may read a stored secret, exactly, where that is not so already. */
export const readBy = Effect.fn("connect.readBy")(function* readBy(
  name: string,
  readers: readonly string[]
) {
  const store = yield* TokenStore;
  const now = yield* store.readersOf(name);
  const isRight = Option.exists(
    now,
    (each) =>
      each.length === readers.length &&
      readers.every((reader) => each.includes(reader))
  );
  if (!isRight) {
    yield* store.setReaders(name, readers);
  }
});

/**
 * Whether a secret a caller names is not connect's alone, so connect must not send it: true only
 * when it is there and connect is not its one reader (another worker may read it too, or no reader is named, which
 * iii's secrets worker takes as nobody, connect included). One that is not there is
 * left to whoever reads it, which refuses it; a store that cannot say counts as shared.
 */
export const sharedBeyondConnect = (name: string) =>
  Effect.gen(function* shared() {
    const store = yield* TokenStore;
    const sole = yield* store
      .soleReader(name)
      .pipe(Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false)));
    const present = yield* store.readersOf(name).pipe(
      Effect.map(Option.isSome),
      Effect.catchTag("TokenStoreFailed", () => Effect.succeed(true))
    );
    return present && !sole;
  });
