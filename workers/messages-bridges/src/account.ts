// Whether the homeserver still accepts this worker's own token: Matrix whoami with the token the
// worker resolves for every request, through the same `homeserver` path every other request takes.
// It answers the account the token belongs to and whether it is the one the environment names. A
// failure names only its kind: never the token, a header, the address or the homeserver's words.
import { Effect, Option, Schema } from "effect";
import { implement } from "iii-effect";
import { BackendUnavailable } from "messages/backend";

import { accountCheck } from "./contracts.ts";
import { BACKEND, json } from "./http.ts";
import { homeserver, Machine, notSetUp } from "./machine.ts";
import { note } from "./shared.ts";

const WHOAMI = "/_matrix/client/v3/account/whoami";
/** How long the check waits for the homeserver. */
const SECONDS = 10;
/** The homeserver refused the token: unknown, expired or logged out. */
const TOKEN_REFUSED = new Set([401, 403]);

const Whoami = Schema.Struct({ user_id: Schema.String });

type Kind =
  | "not set up on this machine"
  | "token unreadable"
  | "no answer"
  | "unexpected answer";

const unavailable = (kind: Kind) =>
  note({ check: kind }).pipe(
    Effect.andThen(
      Effect.fail(
        new BackendUnavailable({
          backend: BACKEND,
          reason: `the account check found ${kind}`,
        })
      )
    )
  );

export const accountCheckLive = implement(accountCheck, () =>
  Effect.gen(function* checking() {
    yield* notSetUp.pipe(
      Effect.catchTag("BackendUnavailable", () =>
        unavailable("not set up on this machine")
      )
    );
    const { user } = yield* Machine;
    const where = yield* homeserver.pipe(
      Effect.catchTag("BackendUnavailable", () =>
        unavailable("token unreadable")
      )
    );
    const answer = yield* json(where, {
      method: "GET",
      path: WHOAMI,
      seconds: SECONDS,
    }).pipe(
      Effect.map(Option.some),
      Effect.catchTags({
        BackendUnavailable: () => unavailable("no answer"),
        Refused: ({ status }) =>
          status !== undefined && TOKEN_REFUSED.has(status)
            ? Effect.succeed(Option.none())
            : unavailable("unexpected answer"),
      })
    );
    if (Option.isNone(answer)) {
      yield* note({ check: "token refused" });
      return { ok: false, user_id: null };
    }
    const said = Schema.decodeUnknownOption(Whoami)(answer.value);
    if (Option.isNone(said)) {
      return yield* unavailable("unexpected answer");
    }
    const ok = said.value.user_id === user;
    yield* note({ check: ok ? "accepted" : "another account" });
    return { ok, user_id: said.value.user_id };
  })
);
