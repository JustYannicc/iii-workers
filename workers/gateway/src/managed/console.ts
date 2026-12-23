import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  CONSOLE_NAMESPACE,
  consoleAdmit,
  ConsoleRefused,
  consoleRegister,
} from "./console-contract.ts";

// The engine allows these on every port, whatever its list says. Observed, they would show a page
// the pool's log lines and the access keys of its streams. The console needs none of them.
const ALWAYS_ALLOWED = [
  "engine::channels::create",
  "engine::log::info",
  "engine::log::warn",
  "engine::log::error",
  "engine::log::debug",
  "engine::log::trace",
  "engine::baggage::get",
  "engine::baggage::set",
  "engine::baggage::get_all",
];

// `ade` is the console's worker. A tab ends each handler's id with its own: `console-` and a UUID,
// or two base-36 parts where the page is not a secure context.
const OWN = /^(?:ade|iii::console)::|::console-[0-9a-z]+(?:-[0-9a-z]+)+$/u;

const decide = <A>(allowed: boolean, answer: A) =>
  Effect.gen(function* answerEngine() {
    (yield* EvlogLogger).set({ allowed });
    return yield* allowed
      ? Effect.succeed(answer)
      : Effect.fail(new ConsoleRefused());
  });

const admit = implement(consoleAdmit, ({ headers }) =>
  // A browser names the page behind every WebSocket it opens. The console connects without a
  // browser, so an origin means a website reached the port directly.
  decide(headers.origin === undefined, {
    forbidden_functions: ALWAYS_ALLOWED,
    namespaces: { [CONSOLE_NAMESPACE]: [] },
  })
);

const register = implement(consoleRegister, ({ function_id, namespace }) =>
  // A session that never announces its namespace registers in the pool's.
  decide(namespace === CONSOLE_NAMESPACE && OWN.test(function_id), {
    function_id,
  })
);

export const consoleChecks = [admit, register] as const;
