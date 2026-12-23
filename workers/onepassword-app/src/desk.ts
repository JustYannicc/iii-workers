// The sign-in under way: at most one, in a process of its own that ends with it.
import { fork } from "node:child_process";
import type { ChildProcess, Serializable } from "node:child_process";

import { Context, Effect, Layer, Option, Schema } from "effect";
import type { Offer } from "onepassword/login-provider";

import { Answered, SIGN_IN_MS } from "./messages.ts";
import type { Ask, ReleaseAsk, Reply } from "./messages.ts";
import type { ShowNotice } from "./notice.ts";

/** How long the person gets to unlock 1Password. Below the browser's own 75 seconds. */
const UNLOCK_MS = 70_000;
/** How long an answer may take once it is unlocked. Below the browser's own 8 seconds. */
const ANSWER_MS = 7000;

interface SignIn {
  readonly child: ChildProcess;
  readonly origin: string;
  ending?: NodeJS.Timeout;
  logins: readonly Offer[];
  /** What was handed over of each login. */
  readonly given: Map<string, Set<string>>;
}

export interface DeskOptions {
  /** The file the reading process runs, with the argument `reader`. */
  readonly entry: string;
  readonly notice: ShowNotice;
  readonly answerMs?: number;
  readonly signInMs?: number;
  readonly unlockMs?: number;
}

/** The argument that makes the worker's own file the reading process. */
export const READER = "reader";

const decodeAnswered = Schema.decodeUnknownOption(Answered);

let asked = 0;

/** One question to the reading process, and the answer to that very one. */
const askChild = (
  child: ChildProcess,
  ask: Ask,
  withinMs: number,
  unlocked?: () => void
) => {
  const none: Reply = { problem: ask.op === "find" ? "not_unlocked" : "ended" };
  asked += 1;
  const number = asked;
  return Effect.callback<Reply>((resume) => {
    const gone = () => {
      resume(Effect.succeed(none));
    };
    const answered = (message: Serializable) => {
      const answer = Option.getOrUndefined(decodeAnswered(message));
      if (answer?.number !== number) {
        return;
      }
      if (answer.reply === undefined) {
        unlocked?.();
      } else {
        resume(Effect.succeed(answer.reply));
      }
    };
    child.on("message", answered);
    child.on("exit", gone);
    // One that cannot be reached any more says so with `error` or `exit`.
    child.on("error", gone);
    child.send({ ask, number });
    return Effect.sync(() => {
      child.off("message", answered);
      child.off("exit", gone);
      child.off("error", gone);
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: withinMs,
      orElse: () => Effect.succeed(none),
    })
  );
};

export const deskOver = ({
  answerMs = ANSWER_MS,
  entry,
  notice,
  signInMs = SIGN_IN_MS,
  unlockMs = UNLOCK_MS,
}: DeskOptions) => {
  let current: SignIn | undefined;

  const end = (signIn = current) => {
    if (signIn === undefined) {
      return;
    }
    clearTimeout(signIn.ending);
    signIn.child.kill("SIGKILL");
    if (current === signIn) {
      current = undefined;
    }
  };

  const begin = (origin: string): SignIn => {
    end();
    const { HOME = "", PATH = "", TMPDIR = "", USER = "" } = process.env;
    const child = fork(entry, [READER], {
      // Nothing of the worker's environment or flags is for a process that reads 1Password.
      env: { HOME, PATH, TMPDIR, USER },
      // Nor may another program of the person's open Node's debugger in it.
      execArgv: ["--disable-sigusr1"],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const signIn: SignIn = {
      child,
      given: new Map(),
      logins: [],
      origin,
    };
    child.on("error", () => {
      end(signIn);
    });
    child.on("exit", () => {
      end(signIn);
    });
    current = signIn;
    return signIn;
  };

  return {
    /** The logins already shown for this page in the sign-in under way. */
    shown: (origin: string) =>
      current?.origin === origin && current.logins.length > 0
        ? current.logins
        : undefined,

    /** Asks the person to unlock 1Password for this page, and lists its logins. */
    unlock: (origin: string, account: string, version: string) =>
      Effect.gen(function* unlock() {
        const signIn = begin(origin);
        const window = notice(new URL(origin).host, () => {
          end(signIn);
        });
        const reply = yield* askChild(
          signIn.child,
          { account, op: "find", origin, version },
          unlockMs,
          () => {
            signIn.ending = setTimeout(() => {
              end(signIn);
            }, signInMs);
          }
        ).pipe(Effect.ensuring(Effect.sync(window.close)));
        // Without a part to hand over there is nothing to keep 1Password open for.
        if (
          "logins" in reply &&
          reply.logins.some(({ parts }) => parts.length > 0)
        ) {
          signIn.logins = reply.logins;
        } else {
          end(signIn);
        }
        return reply;
      }),

    release: (origin: string, id: string, parts: ReleaseAsk["parts"]) =>
      Effect.gen(function* release() {
        const signIn = current;
        const login = signIn?.logins.find((one) => one.id === id);
        if (signIn === undefined || login === undefined) {
          const problem = signIn === undefined ? "ended" : "not_for_page";
          return { problem } satisfies Reply;
        }
        const reply = yield* askChild(
          signIn.child,
          { id, op: "release", origin, parts },
          answerMs
        );
        if ("released" in reply) {
          const given = signIn.given.get(id) ?? new Set();
          signIn.given.set(id, given);
          for (const part of parts) {
            given.add(part);
          }
          // Nothing is left to ask for: 1Password is closed now, not when the time is up.
          if (login.parts.every((part) => given.has(part))) {
            end(signIn);
          }
        } else if (
          "problem" in reply &&
          (reply.problem === "ended" || reply.problem === "unreadable")
        ) {
          // Too slow, or 1Password was locked: a new sign-in asks the person again.
          end(signIn);
        }
        return reply;
      }),

    end: () => {
      end();
    },
  };
};

export class Desk extends Context.Service<Desk, ReturnType<typeof deskOver>>()(
  "onepassword-app/Desk"
) {}

export const deskLayer = (options: DeskOptions) =>
  Layer.effect(
    Desk,
    Effect.acquireRelease(
      Effect.sync(() => deskOver(options)),
      (desk) => Effect.sync(desk.end)
    )
  );
