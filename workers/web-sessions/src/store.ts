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
   * stays so.
   */
  readonly write: (
    site: string,
    account: string,
    saved: Saved,
    options?: { readonly fresh?: boolean }
  ) => Effect.Effect<void, StoreFailed>;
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
        read: (site, account) =>
          heldAt(sessionName(site, account), "read a session").pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.succeed(Option.none<Saved>()),
                onSome: (value) =>
                  Schema.decodeEffect(SavedJson)(value).pipe(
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
        write: (site, account, saved) =>
          Effect.gen(function* save() {
            const operation = "save a session";
            const name = sessionName(site, account);
            const held = yield* heldAt(name, operation);
            const value = yield* Schema.encodeEffect(SavedJson)(saved).pipe(
              Effect.orDie
            );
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
): Layer.Layer<Sessions> & { readonly kept: Map<string, Saved> } => {
  const kept = new Map(Object.entries(initial));
  const layer = Layer.succeed(
    Sessions,
    Sessions.of({
      read: (site, account) =>
        Effect.sync(() =>
          Option.fromUndefinedOr(kept.get(`${site}/${account}`))
        ),
      remove: (site, account) =>
        Effect.sync(() => kept.delete(`${site}/${account}`)),
      write: (site, account, saved) =>
        Effect.sync(() => {
          kept.set(`${site}/${account}`, saved);
        }),
    })
  );
  return Object.assign(layer, { kept });
};
