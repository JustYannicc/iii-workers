// How this worker reaches 1Password, chosen once at start: through a 1Password Connect server when
// OP_CONNECT_HOST names one, else straight to 1Password as a service account. Never one in place
// of the other: a Connect server that does not answer is an error, since falling back would spend
// the service account's daily requests without anyone knowing.
import { Config, Effect, Layer, Option } from "effect";

import { connectServerStore } from "./connect-server.ts";
import { serviceAccountStore } from "./sdk.ts";
import { OnePassword } from "./store.ts";

export const layer = (version: string) =>
  Layer.effect(
    OnePassword,
    Effect.gen(function* chooseAccess() {
      // A host that cannot be read is one that may not be used, never none.
      const host = yield* Config.option(Config.String("OP_CONNECT_HOST")).pipe(
        Effect.map(Option.filter((named) => named.trim() !== "")),
        Effect.orElseSucceed(() => Option.some("unreadable"))
      );
      return yield* Option.match(host, {
        onNone: () => serviceAccountStore(version),
        onSome: (named) => connectServerStore(named),
      });
    })
  );
