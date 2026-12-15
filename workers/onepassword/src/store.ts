/* oxlint-disable max-classes-per-file -- the store and the one way it fails. */
// The 1Password store as the functions see it: list vaults, and create, read and delete one
// item. `src/sdk.ts` builds it over 1Password's SDK; tests build it over a map. Values
// are `Redacted` from here on, so a stray log line prints `<redacted>`.
import { setTimeout as pause } from "node:timers/promises";

import {
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Redacted,
  Semaphore,
} from "effect";

/** Why a call to 1Password failed, as the functions answer it. Never the SDK's own message. */
export type FailureKind =
  /** No service account token: not in the environment, and no token file with one. */
  | "token_missing"
  /** The token file can be read by other users, so it is not used. */
  | "token_file_exposed"
  /** The token was refused, has expired or is malformed. */
  | "auth"
  /** No item (or vault) at the given id. */
  | "not_found"
  /** The service account may not do this in that vault. */
  | "permission"
  | "rate_limited"
  /** 1Password refused a write because another one changed the vault at the same moment. */
  | "conflict"
  | "other";

export class StoreFailed extends Data.TaggedError("StoreFailed")<{
  readonly kind: FailureKind;
  /** The SDK error's class name, when it has one of its own. Never its message. */
  readonly cause?: string;
}> {}

export interface Vault {
  readonly id: string;
  readonly title: string;
}

/** What an item listing needs. No item fields or notes. */
export interface Overview {
  readonly id: string;
  readonly title: string;
  readonly vaultId: string;
  readonly tags: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** An item as the worker reads it: its tags, and the value of its secret field if it has one. */
export interface StoredItem {
  readonly tags: readonly string[];
  readonly value: string | undefined;
}

/**
 * The part of a 1Password client the worker uses, in its own words: plain strings and Promises,
 * so the SDK and a stand-in both fit. Every method may throw as the SDK does.
 */
export interface Port {
  readonly vaults: () => Promise<readonly Vault[]>;
  readonly items: (vaultId: string) => Promise<readonly Overview[]>;
  /** Creates an item; answers its id. */
  readonly create: (item: {
    readonly vaultId: string;
    readonly title: string;
    readonly tags: readonly string[];
    readonly value: string;
  }) => Promise<string>;
  readonly read: (vaultId: string, itemId: string) => Promise<StoredItem>;
  readonly remove: (vaultId: string, itemId: string) => Promise<void>;
}

export interface ItemStore {
  /** Whether a usable token is there, asked again each time: a token file may appear or change. */
  readonly token: () => TokenState;
  /** A short hash of the token in use now, "" without one: what status remembers its answer by. */
  readonly tokenTag: () => string;
  readonly items: (
    vaultId: string
  ) => Effect.Effect<readonly Overview[], StoreFailed>;
  readonly vaults: Effect.Effect<readonly Vault[], StoreFailed>;
  readonly create: (item: {
    readonly vaultId: string;
    readonly title: string;
    readonly tags: readonly string[];
    readonly value: Redacted.Redacted;
  }) => Effect.Effect<string, StoreFailed>;
  readonly read: (
    vaultId: string,
    itemId: string
  ) => Effect.Effect<
    {
      readonly tags: readonly string[];
      readonly value: Option.Option<Redacted.Redacted>;
    },
    StoreFailed
  >;
  /** Run the last checks inside the write queue. Never retry a deletion on a stale decision. */
  readonly removeIf: <E, R>(
    vaultId: string,
    itemId: string,
    check: Effect.Effect<boolean, E, R>
  ) => Effect.Effect<boolean, E | StoreFailed, R>;
  readonly remove: (
    vaultId: string,
    itemId: string
  ) => Effect.Effect<void, StoreFailed>;
}

export class OnePassword extends Context.Service<OnePassword, ItemStore>()(
  "onepassword/OnePassword"
) {}

// The SDK's own error classes, by name rather than `instanceof`, so a stand-in or a second copy
// of the SDK is read the same way.
const BY_CLASS = new Map<string, FailureKind>([
  ["AuthExpiredError", "auth"],
  ["DesktopSessionExpiredError", "auth"],
  ["RateLimitExceededError", "rate_limited"],
]);

// What the SDK's messages say, checked in this order.
const BY_PHRASE: readonly (readonly [FailureKind, readonly string[]])[] = [
  [
    "auth",
    [
      "service account token",
      "not authenticated",
      "unauthorized",
      "auth expired",
    ],
  ],
  ["not_found", ["not found", "doesn't exist", "does not exist"]],
  ["permission", ["permission", "forbidden"]],
  [
    "rate_limited",
    [
      "rate limit",
      "too many requests",
      "maximum number of this type of requests",
    ],
  ],
  ["conflict", ["data conflict"]],
];

/**
 * What a thrown SDK error means. The SDK (0.5) throws plain `Error`s for most failures, so the
 * message is read, lowercased, against the phrases its core uses ("resource not found", "you are
 * not authenticated", "invalid service account token", "you don't have the right permissions").
 * The message itself goes nowhere.
 */
export const classify = (error: Error): StoreFailed => {
  if (error instanceof StoreFailed) {
    return error;
  }
  const name =
    error.constructor.name === "Error" ? undefined : error.constructor.name;
  const cause = name === undefined ? {} : { cause: name };
  const byClass = name === undefined ? undefined : BY_CLASS.get(name);
  if (byClass !== undefined) {
    return new StoreFailed({ kind: byClass, ...cause });
  }
  const message = error.message.toLowerCase();
  const kind =
    BY_PHRASE.find(([, phrases]) =>
      phrases.some((phrase) => message.includes(phrase))
    )?.[0] ?? "other";
  return new StoreFailed({ kind, ...cause });
};

/** How often a write that meets a conflict is tried, and the pause before the next try grows by. */
export const CONFLICT_TRIES = 3;
export const CONFLICT_PAUSE_MS = 250;

/** A usable token, or why there is none. */
export type TokenState = "present" | "token_missing" | "token_file_exposed";

/**
 * The store over a port. `connect` makes the client (and signs in). It is asked again after a
 * failed sign-in, after 1Password refuses the token (revoked or expired), and when `stale` says
 * the token changed since the client signed in, so a token that appears, is replaced or comes
 * back is used on the next call without a restart. Undefined: no token can ever come. `state`
 * says whether a usable token is there now.
 */
export const storeOver = (
  connect: (() => Promise<Port>) | undefined,
  state: () => TokenState = () =>
    connect === undefined ? "token_missing" : "present",
  stale: () => boolean = () => false,
  tag: () => string = () => ""
): ItemStore => {
  let client: Promise<Port> | undefined;
  const port = async (): Promise<Port> => {
    if (connect === undefined) {
      throw new StoreFailed({ kind: "token_missing" });
    }
    if (client !== undefined && stale()) {
      client = undefined;
    }
    if (client === undefined) {
      const made = connect();
      client = made;
      made.catch(() => {
        if (client === made) {
          client = undefined;
        }
      });
    }
    return await client;
  };
  // 1Password refuses concurrent writes to one vault ("data conflict occurred on the server",
  // measured with the SDK 0.5: three of four simultaneous creates failed). So this worker writes
  // one at a time, and a write that still meets a conflict (another client writing the vault)
  // is tried again, a little later each time.
  const writes = Semaphore.makeUnsafe(1);
  const retryingConflicts = async <A>(
    write: () => Promise<A>,
    attempt = 1
  ): Promise<A> => {
    try {
      return await write();
    } catch (error) {
      const failure = classify(
        error instanceof Error ? error : new Error(String(error))
      );
      if (failure.kind !== "conflict" || attempt >= CONFLICT_TRIES) {
        throw error;
      }
      await pause(attempt * CONFLICT_PAUSE_MS);
      return await retryingConflicts(write, attempt + 1);
    }
  };
  const use = <A>(f: (each: Port) => Promise<A>) =>
    Effect.tryPromise({
      // What a promise rejects with is not typed; anything but an Error becomes one.
      catch: (thrown) =>
        classify(thrown instanceof Error ? thrown : new Error(String(thrown))),
      try: async () => await f(await port()),
    }).pipe(
      // A token 1Password refuses now (revoked, expired) is not kept: the next call signs in
      // again, with whatever token is there by then.
      Effect.tapError((failure) =>
        Effect.sync(() => {
          if (failure.kind === "auth") {
            client = undefined;
          }
        })
      )
    );
  // An interrupted invocation cannot cancel the SDK promise. Keep the permit until it settles.
  const write = <A>(f: (each: Port) => Promise<A>) =>
    use(
      async (each) => await retryingConflicts(async () => await f(each))
    ).pipe(Effect.uninterruptible, writes.withPermits(1));
  return {
    create: ({ value, ...item }) =>
      write(
        async (each) =>
          await each.create({ ...item, value: Redacted.value(value) })
      ),
    items: (vaultId) => use(async (each) => await each.items(vaultId)),
    read: (vaultId, itemId) =>
      use(async (each) => await each.read(vaultId, itemId)).pipe(
        Effect.map(({ tags, value }) => ({
          tags,
          value: Option.fromUndefinedOr(value).pipe(Option.map(Redacted.make)),
        }))
      ),
    remove: (vaultId, itemId) =>
      write(async (each) => {
        await each.remove(vaultId, itemId);
      }),
    removeIf: (vaultId, itemId, check) =>
      writes.withPermits(1)(
        Effect.gen(function* checkedRemoval() {
          if (!(yield* check)) {
            return false;
          }
          yield* use(async (each) => {
            await each.remove(vaultId, itemId);
          }).pipe(Effect.uninterruptible);
          return true;
        })
      ),
    token: state,
    tokenTag: tag,
    vaults: use(async (each) => await each.vaults()),
  };
};

/** The store over a port, as a layer: what tests provide with a stand-in. */
export const layerOver = (connect: (() => Promise<Port>) | undefined) =>
  Layer.sync(OnePassword, () => storeOver(connect));
