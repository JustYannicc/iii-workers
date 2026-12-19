// Whether the homeserver still accepts this worker's own token: Matrix whoami with the token the
// worker resolves for every request, through the same `homeserver` path every other request takes.
// It answers the account the token belongs to and whether it is the one the environment names. A
// failure names only its kind: never the token, a header, the address or the homeserver's words.
// Apart from that, and never changing ok, it lists the logins found at the bridges that no account
// keeps and no sign-in in this worker's memory holds (sweep.ts), with who each is; its wide event counts them.
import { Effect, Option, Schema } from "effect";
import { implement } from "iii-effect";
import { BackendUnavailable } from "messages/backend";

import { accountCheck } from "./contracts.ts";
import { BACKEND, json } from "./http.ts";
import { homeserver, Machine, notSetUp } from "./machine.ts";
import { note } from "./shared.ts";
import { heldInMemory } from "./sign-in.ts";
import { foundLogins } from "./sweep.ts";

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
    // The token first, so a bridge that stalls never keeps ok from coming back.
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
    // None when the homeserver refused the token; else whose it says the token is.
    const said = Option.isNone(answer)
      ? undefined
      : Schema.decodeUnknownOption(Whoami)(answer.value);
    if (said !== undefined && Option.isNone(said)) {
      return yield* unavailable("unexpected answer");
    }
    // Apart from whether the token is accepted: the logins found that no account keeps, each bridge
    // asked for at most foundSeconds, by count alone on the wide event, since each names a person.
    const found = yield* foundLogins(heldInMemory);
    yield* note({ found: found.count });
    if (said === undefined) {
      yield* note({ check: "token refused" });
      return { found, ok: false, user_id: null };
    }
    const ok = said.value.user_id === user;
    yield* note({ check: ok ? "accepted" : "another account" });
    return { found, ok, user_id: said.value.user_id };
  })
);
