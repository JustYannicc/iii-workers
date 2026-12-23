// The two calls of iii's browser. The wide event gets counts and codes, never a site, a title, a
// username or a value.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { Callers, pageAt } from "onepassword/login-provider";

import manifest from "../package.json" with { type: "json" };
import { findLogins, releaseLogin } from "./contracts.ts";
import { Desk } from "./desk.ts";
import { failed } from "./problems.ts";
import type { Problem } from "./problems.ts";
import { settings } from "./settings.ts";

/** The only worker these functions answer, in this worker's namespace. */
const BROWSER_WORKER = "browser";

/** Why this call gets nothing, whatever it asks; undefined when it may go on. */
const refusal = (input: {
  readonly _caller_worker_id?: string | undefined;
  readonly origin: string;
}) =>
  Effect.gen(function* checkCaller() {
    const callers = yield* Callers;
    const caller = yield* callers
      .nameOf(input._caller_worker_id)
      .pipe(Effect.map(Option.getOrUndefined), Effect.option);
    if (Option.isNone(caller)) {
      return "caller_unknown" as const;
    }
    if (caller.value !== BROWSER_WORKER) {
      return "logins_forbidden" as const;
    }
    return pageAt(input.origin) === undefined
      ? ("page_not_safe" as const)
      : undefined;
  });

const refuse = (problem: Problem, detail = "") =>
  Effect.gen(function* logRefusal() {
    const log = yield* EvlogLogger;
    const reply = failed(problem);
    log.set({ logins: { code: reply.error.code, detail } });
    return reply;
  });

export const findLoginsLive = implement(findLogins, (input) =>
  Effect.gen(function* find() {
    const log = yield* EvlogLogger;
    const desk = yield* Desk;
    log.set({ logins: { op: "find", unlock: input.unlock === true } });
    const refused = yield* refusal(input);
    if (refused !== undefined) {
      return yield* refuse(refused);
    }
    const { account } = yield* settings.get;
    if (account.trim() === "") {
      return yield* refuse("account_not_set");
    }
    const shown = desk.shown(input.origin);
    if (shown !== undefined) {
      return { logins: shown };
    }
    if (input.unlock !== true) {
      return {
        locked: {
          message: "1Password asks you on your computer",
          title: "Show my 1Password logins",
        },
      };
    }
    const reply = yield* desk.unlock(
      input.origin,
      account.trim(),
      manifest.version
    );
    if ("logins" in reply) {
      log.set({ logins: { found: reply.logins.length } });
      return { logins: reply.logins };
    }
    return yield* "problem" in reply
      ? refuse(reply.problem, reply.detail)
      : refuse("unreadable");
  })
);

export const releaseLoginLive = implement(releaseLogin, (input) =>
  Effect.gen(function* release() {
    const log = yield* EvlogLogger;
    const desk = yield* Desk;
    log.set({ logins: { op: "release" } });
    const refused = yield* refusal(input);
    if (refused !== undefined) {
      return yield* refuse(refused);
    }
    const reply = yield* desk.release(input.origin, input.id, input.parts);
    if ("released" in reply) {
      log.set({ logins: { released: input.parts.length } });
      return reply.released;
    }
    return yield* "problem" in reply
      ? refuse(reply.problem)
      : refuse("unreadable");
  })
);
