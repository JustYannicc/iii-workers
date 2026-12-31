/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The person's website logins from a keeper: a program under another user that holds the vaults' keys
// itself and answers one question to a connection, over a Unix socket only some may open. This worker
// then never has a key that reads them all.
import { existsSync } from "node:fs";
import { createConnection } from "node:net";

import {
  Clock,
  Config,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Schema,
} from "effect";

import { LoginPart } from "./contracts.ts";
import { Refused } from "./refusals.ts";
import type { Problem } from "./refusals.ts";

/** Below the 8 seconds the browser waits. */
const ANSWERS = "7 seconds";
const LONGEST = 262_144;
/** `status` has up to 500 lines, and the title of every login held back and of whatever is no login. */
const LONGEST_STATUS = 8_388_608;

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

/** What the keeper says of itself: titles and counts, never a user name or a value. */
const Status = Schema.Struct({
  away: Schema.Int,
  foreign_key_at: Schema.optionalKey(Schema.Finite),
  held: Schema.Array(Named),
  lines: Schema.Array(
    Schema.Struct({
      at: Schema.Finite,
      host: Schema.String,
      title: Schema.String,
    })
  ),
  vaults: Schema.Array(
    Schema.Struct({
      others: Schema.Array(
        Schema.Struct({ category: Schema.String, title: Schema.String })
      ),
      title: Schema.String,
    })
  ),
});
export type Status = typeof Status.Type;

/** A password or a code this worker asked for: where, and between when and when. */
export interface Went {
  readonly from: number;
  readonly host: string;
  readonly to: number;
}
const MOST_REMEMBERED = 500;
/** An answer that didn't come in time may still have been given. */
const LATE = 120_000;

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
const exchange = (socketPath: string, question: Schema.Json, longest: number) =>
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
      if (heard.length > longest) {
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
    /** Notes what is asked for now; what comes back says how it ended. */
    readonly asking: (host: string, now: number) => (to: number) => void;
    /** When the keeper last stopped over too many addresses, as far as this worker met it. */
    readonly stoppedAt: () => number | undefined;
    readonly stoppedNow: (at: number) => void;
    readonly went: () => readonly Went[];
  }
>()("onepassword/Keeper") {}

const memory = () => {
  const went: { from: number; host: string; to: number }[] = [];
  let stopped: number | undefined;
  return {
    asking: (host: string, now: number) => {
      const one = { from: now, host, to: Number.POSITIVE_INFINITY };
      went.push(one);
      went.splice(0, went.length - MOST_REMEMBERED);
      return (to: number) => {
        one.to = to;
      };
    },
    stoppedAt: () => stopped,
    stoppedNow: (at: number) => {
      stopped = at;
    },
    went: () => went,
  };
};

export const keeperLayer = Layer.effect(
  Keeper,
  Config.String("OP_KEEPER_SOCKET").pipe(
    Config.withDefault(""),
    Effect.orElseSucceed(() => ""),
    Effect.map((named) => ({ ...memory(), socket: named.trim() || undefined }))
  )
);

const away = () => new Refused({ problem: "keeper_away" });

/**
 * The keeper's answer; undefined when there is no keeper, or one without a key, so that the logins
 * are read as before it. One that is there and fails is a failure, never a reason to look elsewhere.
 */
const ask = <A>(
  question: Schema.Json,
  schema: Schema.Decoder<A>,
  longest = LONGEST
) =>
  Effect.gen(function* askKeeper() {
    const { socket, stoppedNow } = yield* Keeper;
    // The system makes it, in a folder only root writes to: gone, it was taken away.
    if (socket === undefined || !existsSync(socket)) {
      return;
    }
    const said = yield* exchange(socket, question, longest).pipe(
      Effect.mapError(away)
    );
    const failed = Schema.decodeUnknownOption(Schema.fromJsonString(Failure))(
      said
    );
    if (Option.isSome(failed)) {
      const { code, message: words } = failed.value.error;
      if (code === "NO_KEY") {
        return;
      }
      if (code === "TOO_MANY_ADDRESSES") {
        stoppedNow(yield* Clock.currentTimeMillis);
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
  Effect.gen(function* release() {
    const question = ask(
      {
        ask: "release",
        id: input.id,
        origin: input.origin,
        parts: input.parts,
      },
      Released
    );
    // The keeper writes a line for these, which news.ts holds against what was asked here.
    if (!input.parts.some((part) => part !== "username")) {
      return yield* question;
    }
    const { asking } = yield* Keeper;
    const host = URL.parse(input.origin)?.host ?? "";
    const ended = asking(host, yield* Clock.currentTimeMillis);
    return yield* question.pipe(
      Effect.onExit((exit) =>
        Effect.gen(function* note() {
          const now = yield* Clock.currentTimeMillis;
          ended(Exit.isSuccess(exit) ? now : now + LATE);
        })
      )
    );
  });

export const statusAtKeeper = ask({ ask: "status" }, Status, LONGEST_STATUS);
