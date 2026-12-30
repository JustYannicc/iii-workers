/* oxlint-disable max-classes-per-file, no-redeclare -- the session store and the one way it fails; a schema and its type share a name. */
// What a signed-in session is between runs (what a browser keeps for a site: its cookies and
// both storages, never a password), the store it is read from and written to, and the store
// under web-sessions' own name for a visitor's. Accounts' sessions are Connect's: connect-store.ts.
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import manifest from "../package.json" with { type: "json" };
import { Cookie } from "./browser-contracts.ts";
import { compareAndSet } from "./registry.ts";
import { fitted, noteSize, unpacked } from "./session-text.ts";

export class StoreFailed extends Schema.TaggedError<StoreFailed>()(
  "StoreFailed",
  {
    code: Schema.optionalKey(Schema.Literal("account_not_found")),
    operation: Schema.String,
    reason: Schema.String,
  }
) {}

export const Saved = Schema.Struct({
  cookies: Schema.Array(Cookie),
  /**
   * The hosts the session was signed in for, kept with it in the secret store, out of reach of
   * the site records in `state` that any worker can write: it is sent to these and no other.
   */
  hosts: Schema.optionalKey(Schema.Array(Schema.String)),
  saved_at: Schema.String,
  /** Whose account it is, as the site said when it was signed in (`signed_in_as`). */
  signed_in_as: Schema.optionalKey(Schema.String),
  /**
   * The origins a sign-in finished on, for a site whose origins sign in on their own
   * (`sign_in_at`): a call on another is refused before any page. A session saved before this was
   * kept was signed in on the site's first origin.
   */
  signed_in_on: Schema.optionalKey(Schema.Array(Schema.String)),
  storage: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, Schema.String)
  ),
  /** sessionStorage by origin, for apps that keep their token there. */
  session_storage: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.String))
  ),
});
export type Saved = typeof Saved.Type;

const SavedJson = Schema.fromJsonString(Saved);

/**
 * A sign-in a person finished that the site's own check could not confirm. Kept beside the
 * account's session, never in its place, and opened by nothing but another check.
 */
export const Unconfirmed = Schema.Struct({
  /** Tells this one from a newer one that replaced it during a check. */
  id: Schema.String,
  kept_at: Schema.String,
  checked_at: Schema.String,
  /** What the site's description said of the check when it last ran, as a digest. */
  checked_by: Schema.String,
  /** The origin the person signed in for. */
  origin: Schema.String,
  session: Saved,
});
export type Unconfirmed = typeof Unconfirmed.Type;

export interface SessionsShape {
  /** A keeper shares a waiting account with Connect. Local stores have no waiting row. */
  readonly claim?: (
    site: string,
    account: string,
    opening?: string
  ) => Effect.Effect<void, StoreFailed>;
  readonly read: (
    site: string,
    account: string
  ) => Effect.Effect<Option.Option<Saved>, StoreFailed>;
  /**
   * Stores a session. `fresh` is a sign-in's first save, which may create the account's place
   * (for an account Connect keeps); any other save finds it there or fails, so a removed account
   * stays so. An unconfirmed sign-in kept beside it stays, unless `signedIn` says that a sign-in
   * just connected the account.
   */
  readonly write: (
    site: string,
    account: string,
    saved: Saved,
    options?: {
      readonly fresh?: boolean;
      /** Entries of the pages' storage that are never left out, however large the session. */
      readonly keys?: readonly string[];
      readonly signedIn?: boolean;
    }
  ) => Effect.Effect<void, StoreFailed>;
  /** The account's unconfirmed sign-in. `read` never answers it. */
  readonly readUnconfirmed: (
    site: string,
    account: string
  ) => Effect.Effect<Option.Option<Unconfirmed>, StoreFailed>;
  /** Keeps an unconfirmed sign-in and leaves the account's session alone. `fresh` as for `write`. */
  readonly writeUnconfirmed: (
    site: string,
    account: string,
    unconfirmed: Unconfirmed,
    options?: {
      readonly fresh?: boolean;
      readonly keys?: readonly string[];
      /** Whether the account's own session still works: one that does not makes room for this. */
      readonly ownWorks?: boolean;
    }
  ) => Effect.Effect<void, StoreFailed>;
  /** Drops the unconfirmed sign-in alone; whether there was one. */
  readonly dropUnconfirmed: (
    site: string,
    account: string
  ) => Effect.Effect<boolean, StoreFailed>;
  readonly remove: (
    site: string,
    account: string
  ) => Effect.Effect<boolean, StoreFailed>;
}

export class Sessions extends Context.Service<Sessions, SessionsShape>()(
  "web-sessions/Sessions"
) {}

/**
 * The name of a session web-sessions keeps itself: a visitor's, and every account's before
 * Connect kept them (moved at start by move-sessions.ts).
 */
export const sessionName = (site: string, account: string): string =>
  `${manifest.name}.${site}.${account}`;

export const secretDelete = defineFunction({
  description: "Delete a secret.",
  id: "secrets::delete",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

const failed = (operation: string) => (failure: { readonly message: string }) =>
  new StoreFailed({ operation, reason: failure.message });

/** Nobody signs a visitor in, so its store keeps no unconfirmed sign-in. */
const noUnconfirmed = {
  dropUnconfirmed: () => Effect.succeed(false),
  readUnconfirmed: () => Effect.succeed(Option.none<Unconfirmed>()),
  writeUnconfirmed: () =>
    Effect.fail(
      new StoreFailed({
        operation: "keep a sign-in",
        reason: "a visitor has no sign-in to keep",
      })
    ),
} satisfies Partial<Sessions["Service"]>;

/** The text a secret of this worker's own holds, or none when there is no such secret. */
const heldAt = (name: string, operation: string) =>
  resolveSecret(`secret://${name}`).pipe(
    Effect.map((value) => Option.some(Redacted.value(value))),
    Effect.catchIf(
      (failure) => failure.code === "SECRET_NOT_FOUND",
      () => Effect.succeed(Option.none<string>())
    ),
    Effect.mapError(failed(operation))
  );

/**
 * Sessions in iii's secrets worker under this worker's own name, as the only consumer: a
 * visitor's. Written by compare-and-set, which a worker may do to a secret of its own; a secrets
 * worker can keep `secrets::set` for its managers, and this worker is not one. What is swapped is
 * what the secret holds as it is written; a call's read, merge and write share the session's lock.
 */
export const engineSessions: Layer.Layer<Sessions, never, IIIWorker> =
  Layer.effect(
    Sessions,
    Effect.gen(function* engine() {
      const provide = Effect.provideContext(yield* Effect.context<IIIWorker>());
      return Sessions.of({
        ...noUnconfirmed,
        read: (site, account) =>
          heldAt(sessionName(site, account), "read a session").pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.succeed(Option.none<Saved>()),
                onSome: (value) =>
                  Schema.decodeEffect(SavedJson)(unpacked(value)).pipe(
                    Effect.map(Option.some),
                    // A value that no longer decodes is as good as none: sign in again.
                    Effect.orElseSucceed(() => Option.none<Saved>())
                  ),
              })
            ),
            provide
          ),
        remove: (site, account) =>
          Effect.gen(function* forget() {
            const operation = "forget a session";
            const name = sessionName(site, account);
            // Asked only for one that is there: a worker may be refused a secret that is not.
            const held = yield* heldAt(name, operation);
            if (Option.isNone(held)) {
              return false;
            }
            const { deleted } = yield* call(secretDelete, { name }).pipe(
              Effect.mapError(failed(operation))
            );
            return deleted;
          }).pipe(provide),
        write: (site, account, saved, options) =>
          Effect.gen(function* save() {
            const operation = "save a session";
            const name = sessionName(site, account);
            const held = yield* heldAt(name, operation);
            const fits = fitted(
              { session: saved },
              ({ session = saved }) => Schema.encodeSync(SavedJson)(session),
              { keys: options?.keys }
            );
            yield* noteSize(fits);
            const { text: value } = fits;
            if (value === undefined) {
              return yield* new StoreFailed({
                operation,
                reason:
                  "the session is larger than a secret may be; nothing was saved",
              });
            }
            const { swapped } = yield* call(compareAndSet, {
              consumers: [manifest.name],
              expected: Option.getOrNull(held),
              name,
              value,
            }).pipe(Effect.mapError(failed(operation)));
            if (!swapped) {
              return yield* new StoreFailed({
                operation,
                reason: "the session changed meanwhile; nothing was saved",
              });
            }
          }).pipe(provide),
      });
    })
  );

/** Sessions in memory, for tests. */
export const memorySessions = (
  initial: Readonly<Record<string, Saved>> = {}
): Layer.Layer<Sessions> & {
  readonly kept: Map<string, Saved>;
  readonly unconfirmed: Map<string, Unconfirmed>;
  /** Whether each unconfirmed sign-in was kept beside a session said to work. */
  readonly keptBeside: Map<string, boolean | undefined>;
} => {
  const keptBeside = new Map<string, boolean | undefined>();
  const kept = new Map(Object.entries(initial));
  const unconfirmed = new Map<string, Unconfirmed>();
  const layer = Layer.succeed(
    Sessions,
    Sessions.of({
      dropUnconfirmed: (site, account) =>
        Effect.sync(() => unconfirmed.delete(`${site}/${account}`)),
      read: (site, account) =>
        Effect.sync(() =>
          Option.fromUndefinedOr(kept.get(`${site}/${account}`))
        ),
      readUnconfirmed: (site, account) =>
        Effect.sync(() =>
          Option.fromUndefinedOr(unconfirmed.get(`${site}/${account}`))
        ),
      remove: (site, account) =>
        Effect.sync(() => {
          const key = `${site}/${account}`;
          const had = unconfirmed.delete(key);
          return kept.delete(key) || had;
        }),
      write: (site, account, saved, options) =>
        Effect.sync(() => {
          kept.set(`${site}/${account}`, saved);
          if (options?.signedIn === true) {
            unconfirmed.delete(`${site}/${account}`);
          }
        }),
      writeUnconfirmed: (site, account, value, options) =>
        Effect.sync(() => {
          keptBeside.set(`${site}/${account}`, options?.ownWorks);
          unconfirmed.set(`${site}/${account}`, value);
        }),
    })
  );
  return Object.assign(layer, { kept, keptBeside, unconfirmed });
};
