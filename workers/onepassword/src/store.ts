// The 1Password store as the functions see it: list vaults, and create, read and delete one
// item. `src/sdk.ts` builds it over 1Password's SDK, `src/connect-server.ts` over a 1Password
// Connect server; tests build it over a map. Values
// are `Redacted` from here on, so a stray log line prints `<redacted>`.

import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Redacted,
  Semaphore,
} from "effect";

import { cooldowns } from "./cooldown.ts";
import type { Operation } from "./cooldown.ts";
import { classify, StoreFailed } from "./failures.ts";
import type { FailureKind } from "./failures.ts";
import type { KeyOverview, OpenedKey } from "./key-item.ts";
import type { LoginOverview, OpenedLogin } from "./login-item.ts";
import { readQueue } from "./read-queue.ts";

export { classify, StoreFailed } from "./failures.ts";
export type { FailureKind } from "./failures.ts";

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
  /** Creates an item; answers its id. `askedAt` is when it was asked for, before any wait. */
  readonly create: (
    item: {
      readonly vaultId: string;
      readonly title: string;
      readonly tags: readonly string[];
      readonly value: string;
    },
    askedAt?: number
  ) => Promise<string>;
  /**
   * Settles once a new item can be read, for a store that shows it later than it makes it. It
   * writes nothing the caller must wait for, so the next write may start meanwhile.
   */
  readonly shown?: (made: {
    readonly askedAt: number;
    readonly itemId: string;
    readonly vaultId: string;
  }) => Promise<void>;
  /** Starts removing a new item nobody was told of. It settles once begun, and never rejects. */
  readonly discard?: (vaultId: string, itemId: string) => Promise<void>;
  readonly read: (vaultId: string, itemId: string) => Promise<StoredItem>;
  readonly remove: (vaultId: string, itemId: string) => Promise<void>;
  /** The vault's Login items, without a field of any. A port for secrets alone has neither. */
  readonly logins?: (vaultId: string) => Promise<readonly LoginOverview[]>;
  readonly openLogin?: (
    vaultId: string,
    itemId: string
  ) => Promise<OpenedLogin>;
  /** The vault's active API Credential and Password items, without a field of any. */
  readonly keys?: (vaultId: string) => Promise<readonly KeyOverview[]>;
  readonly openKey?: (vaultId: string, itemId: string) => Promise<OpenedKey>;
}

export interface ItemStore {
  /** Set when 1Password is reached through a Connect server rather than as a service account. */
  readonly through?: "connect_server";
  /** Whether a usable token is there, asked again each time: a token file may appear or change. */
  readonly token: () => TokenState;
  /** A short hash of the token in use now, "" without one: what status remembers its answer by. */
  readonly tokenTag: () => string;
  readonly readLimit: () =>
    | { readonly at: number; readonly blocked: boolean }
    | undefined;
  readonly items: (
    vaultId: string
  ) => Effect.Effect<readonly Overview[], StoreFailed>;
  readonly vaults: Effect.Effect<readonly Vault[], StoreFailed>;
  readonly create: (item: {
    /** When the caller asked, so what it waited for before this counts too. Else now. */
    readonly askedAt?: number;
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
  readonly remove: (
    vaultId: string,
    itemId: string
  ) => Effect.Effect<void, StoreFailed>;
  readonly logins: (
    vaultId: string
  ) => Effect.Effect<readonly LoginOverview[], StoreFailed>;
  readonly openLogin: (
    vaultId: string,
    itemId: string
  ) => Effect.Effect<OpenedLogin, StoreFailed>;
  readonly keys: (
    vaultId: string
  ) => Effect.Effect<readonly KeyOverview[], StoreFailed>;
  readonly openKey: (
    vaultId: string,
    itemId: string
  ) => Effect.Effect<OpenedKey, StoreFailed>;
}

export class OnePassword extends Context.Service<OnePassword, ItemStore>()(
  "onepassword/OnePassword"
) {}

/** How often a write that meets a conflict is tried, and the pause before the next try grows by. */
export const CONFLICT_TRIES = 3;
export const CONFLICT_PAUSE_MS = 250;

/** A usable token, or why there is none. */
export type TokenState =
  | "present"
  | "token_missing"
  | "token_file_exposed"
  | "connect_server_address_invalid";

/** Failures that say nothing of whether a rate limit is over. */
const INCONCLUSIVE: ReadonlySet<FailureKind> = new Set([
  "connect_server_address_invalid",
  "connect_server_unreachable",
  "create_unconfirmed",
  "not_understood",
  "other",
  "token_changed",
  "token_file_exposed",
  "token_missing",
]);

const quotaOutcome = (
  failure: StoreFailed,
  error: Error,
  signingIn: boolean
) => {
  if (failure.kind === "rate_limited") {
    return { message: error.message, signingIn };
  }
  return INCONCLUSIVE.has(failure.kind) ? "inconclusive" : undefined;
};

/** How `work` failed, if it did. It never rejects, so nobody has to be waiting for it. */
const failureOf = async (work: Promise<void> | undefined) => {
  let failure: StoreFailed | undefined;
  try {
    await work;
  } catch (error) {
    failure = classify(error instanceof Error ? error : new Error("unknown"));
  }
  return failure;
};

/**
 * The store over a port. `connect` makes the client (and signs in). It is asked again after a
 * failed sign-in, after 1Password refuses the token (revoked or expired) or answers in words this
 * worker does not know, and when `stale` says
 * the token changed since the client signed in, so a token that appears, is replaced or comes
 * back is used on the next call without a restart. Undefined: no token can ever come. `state`
 * says whether a usable token is there now.
 */
export const storeOver = (
  connect: (() => Promise<Port>) | undefined,
  state: () => TokenState = () =>
    connect === undefined ? "token_missing" : "present",
  stale: () => boolean = () => false,
  tag: () => string = () => "",
  now: () => number = () => performance.now()
): ItemStore => {
  const reads = readQueue();
  const writes = Semaphore.makeUnsafe(1);
  let credential: string | undefined;
  let limits = cooldowns(now);
  interface Session {
    readonly port: Promise<Port>;
    pendingUntil: number;
  }
  let client: Session | undefined;
  const signIn = (
    start: () => Promise<Port>,
    recovering: boolean,
    deadline: number
  ) => {
    // Replace a stalled sign-in only when a new probe is due. A late answer
    // from the old session must never dispatch its pending operation.
    if (client === undefined || (recovering && now() >= client.pendingUntil)) {
      client = { port: start(), pendingUntil: deadline };
    }
    return client;
  };

  // Check again inside the permit, including on each conflict retry. A queued write
  // must never move to a replacement account.
  const attempt = async <A>(
    operation: Operation,
    expected: string,
    f: (each: Port) => Promise<A>
  ) => {
    const token = state();
    if (token !== "present" || connect === undefined) {
      throw new StoreFailed({
        kind: token === "present" ? "token_missing" : token,
      });
    }
    if (expected !== tag()) {
      throw new StoreFailed({ kind: "token_changed" });
    }
    if (credential !== expected || (client !== undefined && stale())) {
      client = undefined;
      credential = expected;
      limits = cooldowns(now);
    }
    const probe = limits.begin(operation);
    if (!probe) {
      throw new StoreFailed({ kind: "rate_limited" });
    }
    let signingIn = true;
    let used: Session | undefined;
    try {
      used = signIn(connect, probe.recovering, probe.deadline);
      const each = await used.port;
      signingIn = false;
      if (client !== used || expected !== tag() || stale()) {
        throw new StoreFailed({ kind: "token_changed" });
      }
      used.pendingUntil = Number.POSITIVE_INFINITY;
      if (!probe.current()) {
        throw new StoreFailed({ kind: "other" });
      }
      const answer = await f(each);
      probe.finish();
      return answer;
    } catch (error_) {
      const error =
        error_ instanceof Error
          ? error_
          : new Error(Predicate.isString(error_) ? error_ : "");
      const failure = classify(error);
      // An answer nobody understands may be about the session, so sign in again after it too.
      const refused =
        failure.kind === "auth" || failure.kind === "not_understood";
      if (client === used && (signingIn || refused)) {
        client = undefined;
      }
      probe.finish(quotaOutcome(failure, error, signingIn));
      throw failure;
    }
  };

  // Only a confirmed write conflict is retried. Even an interrupted call holds its
  // permit until the SDK promise settles.
  const use = <A>(operation: Operation, f: (each: Port) => Promise<A>) =>
    Effect.suspend(() => {
      const expected = tag();
      const limit =
        credential === expected ? limits.status(operation) : undefined;
      if (limit?.blocked === true && state() === "present") {
        return Effect.fail(new StoreFailed({ kind: "rate_limited" }));
      }
      const call = Effect.tryPromise({
        catch: (error) =>
          error instanceof StoreFailed
            ? error
            : new StoreFailed({ kind: "other" }),
        try: async () => await attempt(operation, expected, f),
      });
      const write = (count: number): Effect.Effect<A, StoreFailed> =>
        call.pipe(
          Effect.catchIf(
            (failure) => failure.kind === "conflict" && count < CONFLICT_TRIES,
            () =>
              Effect.andThen(
                Effect.sleep(count * CONFLICT_PAUSE_MS),
                write(count + 1)
              )
          )
        );
      const request = Effect.uninterruptible(
        operation === "read" ? call : write(1)
      );
      if (!limit) {
        return operation === "read"
          ? reads.run(request)
          : writes.withPermit(request);
      }
      const permits = operation === "read" ? reads.slots : writes;
      // A probe must not queue behind a stalled SDK call and run after its caller gave up.
      return request.pipe(
        permits.withPermitsIfAvailable(1),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new StoreFailed({ kind: "other" })),
            onSome: Effect.succeed,
          })
        )
      );
    });
  return {
    create: ({ askedAt: asked, value, ...item }) =>
      Effect.suspend(() => {
        // Set once an item is there. Whoever asked is told of it, or it is discarded.
        let drop: (() => Promise<void>) | undefined;
        const discard = Effect.promise(async () => {
          await drop?.();
        });
        return Effect.gen(function* createItem() {
          const askedAt = asked ?? (yield* Clock.currentTimeMillis);
          const { itemId, shown } = yield* use("write", async (each) => {
            const made = await each.create(
              { ...item, value: Redacted.value(value) },
              askedAt
            );
            drop = async () => {
              await each.discard?.(item.vaultId, made);
            };
            return {
              itemId: made,
              shown: failureOf(
                each.shown?.({ askedAt, itemId: made, vaultId: item.vaultId })
              ),
            };
          });
          const failure = yield* Effect.promise(async () => await shown);
          return failure === undefined ? itemId : yield* failure;
        }).pipe(Effect.onError(() => discard));
      }),
    items: (vaultId) => use("read", async (each) => await each.items(vaultId)),
    keys: (vaultId) =>
      use("read", async (each) => (await each.keys?.(vaultId)) ?? []),
    logins: (vaultId) =>
      use("read", async (each) => (await each.logins?.(vaultId)) ?? []),
    openKey: (vaultId, itemId) =>
      use("read", async (each) => {
        const opened = await each.openKey?.(vaultId, itemId);
        if (opened === undefined) {
          throw new StoreFailed({ kind: "not_found" });
        }
        return opened;
      }),
    openLogin: (vaultId, itemId) =>
      use("read", async (each) => {
        const opened = await each.openLogin?.(vaultId, itemId);
        if (opened === undefined) {
          throw new StoreFailed({ kind: "not_found" });
        }
        return opened;
      }),
    read: (vaultId, itemId) =>
      use("read", async (each) => await each.read(vaultId, itemId)).pipe(
        Effect.map(({ tags, value }) => ({
          tags,
          value: Option.fromUndefinedOr(value).pipe(Option.map(Redacted.make)),
        }))
      ),
    readLimit: () => (credential === tag() ? limits.status("read") : undefined),
    remove: (vaultId, itemId) =>
      use("write", async (each) => {
        await each.remove(vaultId, itemId);
      }),
    token: state,
    tokenTag: tag,
    vaults: use("read", async (each) => await each.vaults()),
  };
};

/** The store over a port, as a layer: what tests provide with a stand-in. */
export const layerOver = (connect: (() => Promise<Port>) | undefined) =>
  Layer.sync(OnePassword, () => storeOver(connect));
