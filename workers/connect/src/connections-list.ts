// Ask running workers for their internal declarations by name, each once per connection. Stock workers without a
// declaration are listed only when connect knows how to describe them. The workers whoever runs the
// engine lets send as accounts they do not own (CONNECT_SENDERS) are asked which command-line tools
// use one.
import { Effect, Option, Struct } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { workersList } from "./callees.ts";
import { connectionsChanged, listConnections } from "./contracts.ts";
import { onePasswordAvailability, vaultSettings } from "./keeper.ts";
import { LastAnswers, readOf } from "./last-answers.ts";
import { Operator } from "./operator.ts";
import { downOnOwnServer } from "./own-server.ts";
import { rereadConnections } from "./pages-reread.ts";
import { say } from "./said.ts";
import { RUNNING } from "./service-owners.ts";
import { SharedAnswers } from "./shared-answers.ts";
import type { Connected, Declaration, Worked } from "./shared-answers.ts";
import { StockConnections } from "./stock-connections.ts";
import { VAULT_APP } from "./vault-app.ts";

/** Workers asked at once. */
const AT_ONCE = 8;

const onePasswordStatus = onePasswordAvailability(false).pipe(
  Effect.map(({ state, reason }) => {
    const explanation = reason ?? (state === "working" ? "ok" : "unavailable");
    return {
      ...downOnOwnServer(reason),
      state,
      said: say(`connections-list.${explanation}`).text,
    };
  })
);

type Works = NonNullable<Declaration["works"]>;

/** The row's state by what was found of the worker's own key. */
const KEY_STATES = {
  cant_check: "cant_check",
  not_set: "needs_attention",
  refused: "needs_attention",
  working: "working",
} as const;

/** What the worker's own read says of its key: of a failure, by its tag alone. */
const keyFound = (
  { not_set, refused }: Works,
  answer: Worked
): keyof typeof KEY_STATES => {
  if (answer.works) {
    return "working";
  }
  const names = (tags: readonly string[]) =>
    Option.isSome(answer.tag) && tags.includes(answer.tag.value);
  if (names(not_set)) {
    return "not_set";
  }
  return names(refused) ? "refused" : "cant_check";
};

export const connectionsChangedLive = implement(connectionsChanged, () =>
  Effect.succeed({})
);

/**
 * Whether the worker's own key works, as its row shows it, as far as connect knows, unless `fresh` asks
 * to wait for the worker. None when it names no read of its own.
 */
const keyStatus = Effect.fnUntraced(function* keyStatus(
  worker: string,
  works: Works,
  fresh: boolean
) {
  if (!works.read.startsWith(`${worker}::`)) {
    return Option.none();
  }
  const { reads } = yield* LastAnswers;
  const question = readOf({ read: works.read, worker }, "connections", {
    tell: rereadConnections,
    words: (known) => keyFound(works, known),
  });
  const known = fresh
    ? Option.some(yield* reads.anew(question))
    : yield* reads.last(question);
  return Option.some(
    Option.match(known, {
      // A page from before reads it as one that could not be checked, until it reads again.
      onNone: () => ({ checking: true as const, state: "cant_check" as const }),
      onSome: (answer) => {
        const found = keyFound(works, answer);
        return {
          said: say(`connections-list.key.${found}`).text,
          state: KEY_STATES[found],
        };
      },
    })
  );
});

const declaration = (
  connected: Connected,
  { fresh, running }: { readonly fresh: boolean; readonly running: boolean }
) =>
  Effect.gen(function* readDeclaration() {
    const worker = connected.name;
    const answers = yield* SharedAnswers;
    const said = yield* answers.declared(connected);
    if (Option.isNone(said)) {
      return Option.none();
    }
    const declared = said.value;
    const details = {
      ...Struct.pick(declared, ["name", "needs", "settings"]),
      worker,
    };
    const row =
      running && declared.limits_page !== undefined
        ? { ...details, limits_page: declared.limits_page }
        : details;
    if (worker !== VAULT_APP.worker) {
      const works =
        declared.works === undefined
          ? Option.none()
          : yield* keyStatus(worker, declared.works, fresh);
      return Option.some(
        Option.isNone(works) ? row : { ...row, status: works.value }
      );
    }
    const [status, destination] = yield* Effect.all(
      [
        onePasswordStatus,
        declared.settings === undefined ? vaultSettings : Effect.succeed({}),
      ],
      { concurrency: 2 }
    );
    return Option.some({ ...row, ...destination, status });
  });

/** The command-line tools the running workers in CONNECT_SENDERS say use an account. */
const toolsInUse = Effect.fnUntraced(function* toolsInUse(
  running: ReadonlySet<string>
) {
  const { senders } = yield* Operator;
  const answers = yield* SharedAnswers;
  const asked = [...new Set(Object.values(senders).flat())].filter((name) =>
    running.has(name)
  );
  const said = yield* Effect.forEach(asked, answers.tools, {
    concurrency: AT_ONCE,
  });
  return said.flatMap(Option.getOrElse(() => []));
});

export const listConnectionsLive = implement(
  listConnections,
  ({ fresh = false }) =>
    Effect.gen(function* listConnectionsHandler() {
      const log = yield* EvlogLogger;
      const { workers } = yield* call(workersList, {}).pipe(
        Effect.orElseSucceed(() => ({ workers: [] }))
      );
      const stock = yield* StockConnections;
      const connected = new Map<string, Connected>();
      const running = new Set<string>();
      for (const { name, status, ...connection } of workers) {
        if (name !== null && RUNNING.has(status)) {
          running.add(name);
        }
        if (name !== null && !(stock.has(name) && !RUNNING.has(status))) {
          connected.set(name, { ...connection, name });
        }
      }
      const names = [...connected.values()].toSorted((a, b) =>
        a.name.localeCompare(b.name)
      );
      const [answers, tools] = yield* Effect.all(
        [
          Effect.forEach(
            names,
            (worker) => {
              const known = stock.get(worker.name);
              return known === undefined
                ? declaration(worker, {
                    fresh,
                    running: running.has(worker.name),
                  })
                : known.pipe(Effect.option);
            },
            { concurrency: AT_ONCE }
          ),
          toolsInUse(running),
        ],
        { concurrency: 2 }
      );
      const listed = answers.flatMap((answer) => Option.toArray(answer));
      log.set({
        connect: {
          asked: names.length,
          declared: listed.length,
          tools: tools.length,
        },
      });
      return tools.length === 0
        ? { workers: listed }
        : { tools, workers: listed };
    })
);
