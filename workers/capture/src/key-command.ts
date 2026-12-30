// `node dist/index.js keys …`, in a terminal on the machine the worker runs on, as its user. The
// only way to let a device in or to take one off: on the engine every program could do it.
import { Effect } from "effect";

import { fingerprint } from "./key-list.ts";
import type { KeyList } from "./key-list.ts";
import { addressesOf, keyPlace, openList } from "./key-place.ts";

const USAGE = `keys new                 a code that lets one device in, once, for ten minutes
keys new --for ADDRESS   the same, only from this address (or several, with commas)
keys list                the devices, their fingerprints and when they were let in
keys remove NR           take a device off; its transfers end within seconds
`;

interface Terminal {
  readonly isTerminal: boolean;
  readonly say: (text: string) => void;
}

const day = (time: number) =>
  `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** `keys new`. A code that any device could use goes to a person's eyes only. */
const makeCode = (
  list: KeyList,
  machines: readonly string[],
  terminal: Terminal
) => {
  if (machines.length === 0 && !terminal.isTerminal) {
    terminal.say(
      "A code is only shown in a terminal. Into a pipe goes one for a single device: keys new --for ADDRESS\n"
    );
    return 1;
  }
  const { code, endsAt } = list.newCode(Date.now(), machines);
  terminal.say(
    terminal.isTerminal
      ? `${code}\nGood once, until ${day(endsAt)}.\n`
      : `${code}\n`
  );
  return 0;
};

const listDevices = (list: KeyList, terminal: Terminal) => {
  const devices = list.devices();
  for (const { key, let_in_at, nr, says, taken_back_at } of devices) {
    const gone =
      taken_back_at === null ? "" : `, taken off ${day(taken_back_at)}`;
    terminal.say(
      `${nr}  ${fingerprint(key)}  ${says}  let in ${day(let_in_at)}${gone}\n`
    );
  }
  if (devices.length === 0) {
    terminal.say("No device was let in yet.\n");
  }
  return 0;
};

const remove = (
  list: KeyList,
  nr: string,
  terminal: Terminal,
  required: boolean
) => {
  const done = list.takeBack(Number(nr), Date.now());
  terminal.say(done ? `${nr} is off.\n` : `No device ${nr} is in.\n`);
  if (!required) {
    terminal.say(
      "CAPTURE_KEY_REQUIRED isn't yes here: without a key it can still come in with the login alone.\n"
    );
  }
  return done ? 0 : 1;
};

/** What was asked for, or nothing when it is none of the commands. */
const chosen = (
  list: KeyList,
  args: readonly string[],
  terminal: Terminal,
  required: boolean
) => {
  const [, which = ""] = args;
  switch (`${args[0]} ${args.length}`) {
    case "new 1": {
      return makeCode(list, [], terminal);
    }
    case "new 3": {
      const machines = which === "--for" ? addressesOf(args[2] ?? "") : [];
      return machines === undefined || machines.length === 0
        ? null
        : makeCode(list, machines, terminal);
    }
    case "list 1": {
      return listDevices(list, terminal);
    }
    case "remove 2": {
      return /^[1-9]\d{0,8}$/u.test(which)
        ? remove(list, which, terminal, required)
        : null;
    }
    default: {
      return null;
    }
  }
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
      const code = chosen(list, args, terminal, place.required);
      if (code === null) {
        terminal.say(USAGE);
      }
      return code ?? 2;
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
