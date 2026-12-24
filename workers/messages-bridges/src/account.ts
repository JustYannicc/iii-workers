// Whether the homeserver still accepts this worker's own token: Matrix whoami with the token the
// worker resolves for every request, through the same `homeserver` path every other request takes.
// It answers the account the token belongs to and whether it is the one the environment names. A
// failure names only its kind: never the token, a header, the address or the homeserver's words.
// Apart from that, and never changing ok, it lists the logins found at the bridges that no account
// keeps and no sign-in in this worker's memory holds (sweep.ts), with who each is, and counts the
// rooms that name no receiver on a network whose bridge lists several logins, and the chats the
// bridges invited this account into that it has not joined, which nobody can read although their
// account is connected (receivers.ts); its wide event carries counts only.
// Since those name people, only the command line may ask: the handler admits the caller the engine
// names `iii-cli:call` (`iii call`, and `pnpm call`, which runs it) and refuses every other worker
// before it reads anything.
import { Effect, Option, Schema } from "effect";
import { CurrentInvocation, implement } from "iii-effect";
import { BackendUnavailable, Refused } from "messages/backend";

import { accountCheck } from "./contracts.ts";
import { askJson, BACKEND } from "./http.ts";
import { homeserver, Machine, notSetUp } from "./machine.ts";
import { roomsChecked } from "./receivers.ts";
import { note } from "./shared.ts";
import { heldInMemory } from "./sign-in-registry.ts";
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

/**
 * The name the engine gives a call from the command line: the iii CLI connects as `iii-cli:` and
 * its command, so `iii call` (and `pnpm call`, which runs it) is `iii-cli:call` (iii 0.28.0,
 * measured on a scratch engine). The name is a claim, as every worker name is: this keeps other
 * workers out, not a process that registers as the CLI.
 */
const COMMAND_LINE = "iii-cli:call";

/** Refuses every caller but the command line, saying only that it may not call. */
const fromCommandLine = Effect.gen(function* commandLineOnly() {
  if ((yield* CurrentInvocation)?.caller?.worker === COMMAND_LINE) {
    return;
  }
  yield* note({ check: "caller refused" });
  return yield* new Refused({
    backend: BACKEND,
    reason: "only the command line (iii call) may run the account check",
    status: 403,
  });
});

export const accountCheckLive = implement(accountCheck, () =>
  Effect.gen(function* checking() {
    // Before anything is read: the answer names the logins found at the bridges and who they are.
    yield* fromCommandLine;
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
    const answer = yield* askJson(where, {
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
    // Rooms bridgev2 sends into from whichever login it finds, on a network with several: counts.
    const { shared, waiting } = yield* roomsChecked;
    yield* note({
      found: found.count,
      shared_rooms: shared.networks.reduce((sum, each) => sum + each.rooms, 0),
      waiting_rooms: waiting.networks.reduce(
        (sum, each) => sum + each.rooms,
        0
      ),
    });
    if (said === undefined) {
      yield* note({ check: "token refused" });
      return {
        found,
        ok: false,
        shared_rooms: shared,
        user_id: null,
        waiting_rooms: waiting,
      };
    }
    const ok = said.value.user_id === user;
    yield* note({ check: ok ? "accepted" : "another account" });
    return {
      found,
      ok,
      shared_rooms: shared,
      user_id: said.value.user_id,
      waiting_rooms: waiting,
    };
  })
);
