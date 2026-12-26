// `node dist/index.js passkey add|list|forget`, run by whoever runs this worker, on its machine and as its
// user, with the worker's INBOX_DECIDE_SOCKET and INBOX_DECIDE_URL. No function of the engine does it.
import { Clock, Console, Data, Effect, Option } from "effect";

import {
  deviceOf,
  endInvite,
  forget,
  invite,
  nameOf,
  namesIn,
  passkeyNamed,
} from "./decide/passkeys.ts";
import type { Passkey } from "./decide/passkeys.ts";
import { passkeyPlace, REGISTER_PATH } from "./decide/place.ts";
import { isPrivate } from "./decide/socket.ts";
import {
  codeOf,
  MOST_DEVICES,
  sendAway,
  waitingIn,
} from "./decide/waiting-device.ts";

class CommandRefused extends Data.TaggedError("CommandRefused")<{
  readonly why: string;
}> {
  override get message() {
    return this.why;
  }
}

const readable = (folder: string, name: string) =>
  Option.liftThrowable(passkeyNamed)(folder, name);
const whatOf = (passkey: Pick<Passkey, "kind">) =>
  deviceOf(passkey) ?? "a device";
const madeAt = ({ added }: Pick<Passkey, "added">) =>
  `made ${new Date(added).toISOString()}`;

/** One passkey in a line. A damaged one is named too, so that it can be forgotten. */
const lineOf = (folder: string, name: string) =>
  Option.match(readable(folder, name), {
    onNone: () =>
      `${name}  can't be read, so nobody gets in: forget it, then add`,
    onSome: (passkey) =>
      `${name}  ${whatOf(passkey)}  ${madeAt(passkey)}  ${passkey.synced ? "may be on other devices too" : "on one device"}`,
  });

/** The one made first at the top, a damaged one at the end. */
const inOrder = (folder: string) => {
  const madeOf = (name: string) =>
    Option.match(readable(folder, name), {
      onNone: () => Number.MAX_SAFE_INTEGER,
      onSome: ({ added }) => added,
    });
  return namesIn(folder).toSorted((a, b) => madeOf(a) - madeOf(b));
};

/** The device that waits for its yes, and what it is called; nothing when none does. */
const waitingLines = (folder: string, now: number) => {
  const waiting = waitingIn(folder, now);
  return waiting === undefined
    ? []
    : [
        `${nameOf(waiting.passkey.id)}  ${whatOf(waiting.passkey)}  waits for a yes on the device that decides already, code ${codeOf(waiting.passkey)}`,
      ];
};

const isDamaged = (folder: string, name: string) =>
  Option.isNone(readable(folder, name));

/** Who can still decide once one was taken away. */
const leftIn = (folder: string) => {
  const [left] = namesIn(folder);
  if (left === undefined) {
    return "no device can decide now";
  }
  return Option.match(readable(folder, left), {
    onNone: () => lineOf(folder, left),
    onSome: (passkey) =>
      `${whatOf(passkey)} decides alone now: ${lineOf(folder, left)}`,
  });
};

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
    const now = yield* Clock.currentTimeMillis;
    if (verb === "add" && name === undefined) {
      const kept = namesIn(folder);
      if (kept.length >= MOST_DEVICES) {
        return yield* new CommandRefused({
          why: `two devices decide already: passkey forget <name> removes one, then add works (${kept.join(", ")})`,
        });
      }
      const damaged = kept.find((each) => isDamaged(folder, each));
      if (damaged !== undefined) {
        return yield* new CommandRefused({
          why: `nobody gets in while a passkey can't be read: passkey forget ${damaged} removes it, then add works`,
        });
      }
      // A new link takes the place of whatever came of the one before.
      sendAway(folder);
      const token = invite(folder, now);
      return [`${origin}${REGISTER_PATH}#${token}`];
    }
    if (verb === "list" && name === undefined) {
      return [
        ...inOrder(folder).map((each) => lineOf(folder, each)),
        ...waitingLines(folder, now),
      ];
    }
    if (verb === "forget" && name !== undefined && rest.length === 0) {
      const waiting = waitingIn(folder, now);
      if (waiting !== undefined && nameOf(waiting.passkey.id) === name) {
        sendAway(folder);
        return [`${name} no longer waits`];
      }
      if (!namesIn(folder).includes(name)) {
        return yield* new CommandRefused({ why: "no passkey of that name" });
      }
      // What was made to ask this device goes first: without it the next one would be the only one, and
      // would ask nobody.
      endInvite(folder);
      sendAway(folder);
      const isGone = forget(folder, name);
      // The page may have let one wait in between.
      sendAway(folder);
      return isGone
        ? [`${name} can no longer decide`, leftIn(folder)]
        : yield* new CommandRefused({ why: "it was gone already" });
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
