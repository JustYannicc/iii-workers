/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The person's website logins from a keeper: a program under another user that holds the vaults' keys
// itself and answers one question to a connection, over a Unix socket only some may open. This worker
// then never has a key that reads them all.
import { existsSync } from "node:fs";
import { createConnection } from "node:net";

import { Config, Context, Effect, Layer, Option, Schema } from "effect";

import { LoginPart } from "./contracts.ts";
import { Refused } from "./refusals.ts";
import type { Problem } from "./refusals.ts";

/** Below the 8 seconds the browser waits. */
const ANSWERS = "7 seconds";
const LONGEST = 262_144;

/** A sentence for the person, which this worker passes on as it is. */
const message = Schema.optionalKey(
  Schema.String.check(Schema.isMaxLength(400))
);
const Failure = Schema.Struct({
  error: Schema.Struct({ code: Schema.String, message }),
});
const Named = Schema.Struct({ title: Schema.String, why: Schema.String });

const Found = Schema.Struct({
  elsewhere: Schema.Array(Schema.String),
  held: Schema.Array(Named),
  logins: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      parts: Schema.Array(LoginPart),
      title: Schema.String,
      username: Schema.optionalKey(Schema.String),
      vault: Schema.String,
    })
  ),
  message,
});
export type Found = typeof Found.Type;

const Released = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  password: Schema.optionalKey(Schema.String),
  username: Schema.optionalKey(Schema.String),
});

const PROBLEM = new Map<string, Problem>([
  ["CODE_BEFORE_PASSWORD", "keeper_code_first"],
  ["HELD_BACK", "keeper_held_back"],
  ["LOGIN_NOT_FOR_PAGE", "login_not_for_page"],
  ["LOGIN_PART_MISSING", "login_part_missing"],
  ["NEVER", "keeper_held_back"],
  ["PAGE_NOT_SAFE", "page_not_safe"],
  ["READS_USED_UP", "rate_limited"],
  ["TOO_MANY_ADDRESSES", "keeper_stopped"],
]);

/** One line there, one line back. What goes wrong says nothing of what was read. */
const exchange = (socketPath: string, question: Schema.Json) =>
  Effect.callback<string, "away">((resume) => {
    const socket = createConnection(socketPath);
    let heard = "";
    const end = (answer: Effect.Effect<string, "away">) => {
      socket.destroy();
      resume(answer);
    };
    socket.setEncoding("utf-8");
    socket.on("connect", () => {
      socket.write(`${JSON.stringify(question)}\n`);
    });
    socket.on("data", (part: string) => {
      heard += part;
      if (heard.length > LONGEST) {
        end(Effect.fail("away"));
      }
    });
    socket.on("end", () => {
      end(Effect.succeed(heard));
    });
    socket.on("error", () => {
      end(Effect.fail("away"));
    });
    return Effect.sync(() => {
      socket.destroy();
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: ANSWERS,
      orElse: () => Effect.fail("away" as const),
    })
  );

export class Keeper extends Context.Service<
  Keeper,
  {
    /** The socket the environment names; undefined without one. */
    readonly socket: string | undefined;
  }
>()("onepassword/Keeper") {}

export const keeperLayer = Layer.effect(
  Keeper,
  Config.String("OP_KEEPER_SOCKET").pipe(
    Config.withDefault(""),
    Effect.orElseSucceed(() => ""),
    Effect.map((named) => ({ socket: named.trim() || undefined }))
  )
);

const away = () => new Refused({ problem: "keeper_away" });

/**
 * The keeper's answer; undefined when there is no keeper, or one without a key, so that the logins
 * are read as before it. One that is there and fails is a failure, never a reason to look elsewhere.
 */
const ask = <A>(question: Schema.Json, schema: Schema.Decoder<A>) =>
  Effect.gen(function* askKeeper() {
    const { socket } = yield* Keeper;
    // The system makes it, in a folder only root writes to: gone, it was taken away.
    if (socket === undefined || !existsSync(socket)) {
      return;
    }
    const said = yield* exchange(socket, question).pipe(Effect.mapError(away));
    const failed = Schema.decodeUnknownOption(Schema.fromJsonString(Failure))(
      said
    );
    if (Option.isSome(failed)) {
      const { code, message: words } = failed.value.error;
      if (code === "NO_KEY") {
        return;
      }
      return yield* new Refused({
        problem: PROBLEM.get(code) ?? "keeper_away",
        words,
      });
    }
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
      said
    ).pipe(Effect.mapError(away));
  });

export const findAtKeeper = (origin: string) =>
  ask({ ask: "find", origin }, Found);

export const releaseAtKeeper = (input: {
  readonly id: string;
  readonly origin: string;
  readonly parts: readonly (typeof LoginPart.Type)[];
}) =>
  ask(
    { ask: "release", id: input.id, origin: input.origin, parts: input.parts },
    Released
  );
