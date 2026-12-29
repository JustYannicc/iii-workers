// `node dist/index.js keys …`, in a terminal on the machine the worker runs on, as its user. The
// only way to let a device in or to take one off: on the engine every program could do it.
import { Effect } from "effect";

import type { KeyList } from "./key-list.ts";
import { keyPlace, openList } from "./key-place.ts";

const USAGE = `keys new         a code that lets one device in, once, for ten minutes
keys list        the devices and when they were let in
keys remove NR   take a device off; its transfers end within seconds
`;

interface Terminal {
  readonly isTerminal: boolean;
  readonly say: (text: string) => void;
}

const day = (time: number) =>
  `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;

const run = (list: KeyList, args: readonly string[], terminal: Terminal) => {
  const [what, which, ...more] = args;
  if (what === "new" && which === undefined) {
    if (!terminal.isTerminal) {
      terminal.say("A code is only shown in a terminal, never in a pipe.\n");
      return 1;
    }
    const { code, endsAt } = list.newCode(Date.now());
    terminal.say(`${code}\nGood once, until ${day(endsAt)}.\n`);
    return 0;
  }
  if (what === "list" && which === undefined) {
    const devices = list.devices();
    for (const { let_in_at, nr, says, taken_back_at } of devices) {
      const gone =
        taken_back_at === null ? "" : `, taken off ${day(taken_back_at)}`;
      terminal.say(`${nr}  ${says}  let in ${day(let_in_at)}${gone}\n`);
    }
    if (devices.length === 0) {
      terminal.say("No device was let in yet.\n");
    }
    return 0;
  }
  if (
    what === "remove" &&
    /^[1-9]\d{0,8}$/u.test(which ?? "") &&
    more.length === 0
  ) {
    const done = list.takeBack(Number(which), Date.now());
    terminal.say(done ? `${which} is off.\n` : `No device ${which} is in.\n`);
    return done ? 0 : 1;
  }
  terminal.say(USAGE);
  return 2;
};

/** Run the command. The process's exit code. */
export const keyCommand = (
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  terminal: Terminal
) =>
  Effect.gen(function* runKeyCommand() {
    const place = yield* keyPlace(env);
    if (place === undefined) {
      terminal.say(
        "Set CAPTURE_KEY_ADDRESS and CAPTURE_KEY_FILE as the worker has them.\n"
      );
      return 2;
    }
    const list = yield* openList(place);
    try {
      return run(list, args, terminal);
    } finally {
      list.close();
    }
  }).pipe(
    // A wrong variable or file ends in a sentence, not in a stack trace.
    Effect.catch(({ message }) =>
      Effect.sync(() => {
        terminal.say(`${message}\n`);
        return 1;
      })
    )
  );
