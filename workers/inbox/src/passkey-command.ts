// `node dist/index.js passkey add|list|forget`, run by whoever runs this worker, on its machine and as its
// user, with the worker's INBOX_DECIDE_SOCKET and INBOX_DECIDE_URL. No function of the engine does it.
import { Clock, Console, Data, Effect, Option } from "effect";

import { forget, invite, namesIn, passkeyNamed } from "./decide/passkeys.ts";
import { passkeyPlace, REGISTER_PATH } from "./decide/place.ts";
import { isPrivate } from "./decide/socket.ts";

class CommandRefused extends Data.TaggedError("CommandRefused")<{
  readonly why: string;
}> {
  override get message() {
    return this.why;
  }
}

/** One passkey in a line. A damaged one is named too, so that it can be forgotten. */
const lineOf = (folder: string, name: string) =>
  Option.match(Option.liftThrowable(passkeyNamed)(folder, name), {
    onNone: () =>
      `${name}  can't be read, so nobody gets in: forget it, then add`,
    onSome: ({ added, synced }) =>
      `${name}  made ${new Date(added).toISOString()}  ${synced ? "may be on other devices too" : "on one device"}`,
  });

const USAGE = "usage: passkey add | list | forget <name>";

/** The lines it prints. */
export const passkeyCommand = (
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>
) =>
  Effect.gen(function* runCommand() {
    const { folder, origin } = yield* passkeyPlace(env);
    if (!isPrivate(folder)) {
      return yield* new CommandRefused({
        why: "the folder of INBOX_DECIDE_SOCKET must be this user's and closed to everyone else",
      });
    }
    const [verb, name, ...rest] = args;
    if (verb === "add" && name === undefined) {
      const [kept] = namesIn(folder);
      if (kept !== undefined) {
        return yield* new CommandRefused({
          why: `one device decides already: passkey forget ${kept} removes it, then add works`,
        });
      }
      const token = invite(folder, yield* Clock.currentTimeMillis);
      return [`${origin}${REGISTER_PATH}#${token}`];
    }
    if (verb === "list" && name === undefined) {
      return namesIn(folder).map((each) => lineOf(folder, each));
    }
    if (verb === "forget" && name !== undefined && rest.length === 0) {
      return forget(folder, name)
        ? [`${name} can no longer decide`]
        : yield* new CommandRefused({ why: "no passkey of that name" });
    }
    return yield* new CommandRefused({ why: USAGE });
  });

/** Prints them, or one line on why not, and then exits with 1. */
export const runPasskeyCommand = (args: readonly string[]) =>
  passkeyCommand(args, process.env).pipe(
    Effect.flatMap((lines) =>
      Effect.forEach(lines, (line) => Console.log(line), { discard: true })
    ),
    Effect.catch(({ message }) =>
      Console.error(message).pipe(
        Effect.andThen(
          Effect.sync(() => {
            process.exitCode = 1;
          })
        )
      )
    )
  );
