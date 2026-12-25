import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  consoleAdmit,
  consoleObserve,
  ConsoleRefused,
  consoleRegister,
} from "./console-contract.ts";
import { CONSOLE_NAMESPACE, POOL_NAMESPACE } from "./namespaces.ts";

// The engine allows these on every port, whatever its list says. The console needs none of them.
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

// More than any function of the console needs.
const LONGEST_ID = 256;
const LARGEST_DETAILS = 16_384;

// The SDKs name an observer with a UUID. Fixed names are left to the pool's workers.
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u;

// The console's tabs run the scripts offered here. Sessions may offer none. The console goes without
// its own extra pages, which need what the port refuses.
const TAB_SCRIPTS = "ade::ui::asset";

const own = (namespace: string, id: string) =>
  namespace === CONSOLE_NAMESPACE && id.length <= LONGEST_ID && OWN.test(id);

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

const register = implement(
  consoleRegister,
  ({ args_format, description, function_id, metadata, namespace }) =>
    // A session that never announces its namespace registers in the pool's.
    decide(
      own(namespace, function_id) &&
        JSON.stringify([args_format, description, metadata]).length <=
          LARGEST_DETAILS,
      { function_id }
    )
);

const observe = implement(
  consoleObserve,
  ({
    function_id,
    namespace,
    observer_id,
    target_function_id,
    target_namespace,
  }) =>
    // The console refreshes on its own handlers and on workers coming and going. It has no use for
    // the calls of others, so the panels are not observed either.
    decide(
      UUID.test(observer_id) &&
        own(target_namespace, target_function_id) &&
        ((own(namespace, function_id) && function_id !== TAB_SCRIPTS) ||
          (namespace === POOL_NAMESPACE &&
            function_id === "engine::on-workers-changed")),
      { function_id }
    )
);

// Served in this order: whoever is admitted finds the other two in place.
export const consoleChecks = [register, observe, admit] as const;
