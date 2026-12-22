// How this worker reaches 1Password, chosen once at start: through a 1Password Connect server when
// OP_CONNECT_HOST names one, else straight to 1Password as a service account. Never one in place
// of the other: a Connect server that does not answer is an error, since falling back would spend
// the service account's daily requests without anyone knowing.
import { Config, Context, Effect, Layer, Option } from "effect";

import { CONNECT_TOKEN, connectServerStore, TIMES } from "./connect-server.ts";
import { SERVICE_ACCOUNT_TOKEN, serviceAccountStore } from "./sdk.ts";
import { OnePassword } from "./store.ts";
import type { ItemStore } from "./store.ts";

const named = (variable: string, unreadable: Option.Option<string>) =>
  Config.option(Config.String(variable)).pipe(
    Effect.map(Option.filter((value) => value.trim() !== "")),
    Effect.orElseSucceed(() => unreadable)
  );

// A host that cannot be read is one that may not be used, never none.
const connectHost = named("OP_CONNECT_HOST", Option.some("unreadable"));

export const layer = (version: string) =>
  Layer.effect(
    OnePassword,
    Effect.gen(function* chooseAccess() {
      return yield* Option.match(yield* connectHost, {
        onNone: () => serviceAccountStore(version),
        onSome: (host) => connectServerStore(host),
      });
    })
  );

/**
 * The person's own website logins, in a vault of their own. Reached the same way as the secrets,
 * with a token of its own when there is one, so it can be one that only reads and only that vault.
 */
export class PersonsLogins extends Context.Service<
  PersonsLogins,
  {
    /** Whether it has a token of its own, rather than the one for secrets. */
    readonly ownToken: boolean;
    readonly store: ItemStore;
  }
>()("onepassword/PersonsLogins") {}

const LOGINS_TOKEN = {
  file: "OP_LOGINS_TOKEN_FILE",
  token: "OP_LOGINS_TOKEN",
};

export const loginsLayer = (version: string) =>
  Layer.effect(
    PersonsLogins,
    Effect.gen(function* chooseLoginsAccess() {
      // One named but unreadable stays the one to use: never the other token in its place.
      const own = yield* Effect.all([
        named(LOGINS_TOKEN.token, Option.some("unreadable")),
        named(LOGINS_TOKEN.file, Option.some("unreadable")),
      ]);
      const hasOwn = own.some(Option.isSome);
      const store = yield* Option.match(yield* connectHost, {
        onNone: () =>
          serviceAccountStore(
            version,
            hasOwn ? LOGINS_TOKEN : SERVICE_ACCOUNT_TOKEN
          ),
        onSome: (host) =>
          connectServerStore(
            host,
            TIMES,
            hasOwn ? LOGINS_TOKEN : CONNECT_TOKEN
          ),
      });
      return { ownToken: hasOwn, store };
    })
  );
