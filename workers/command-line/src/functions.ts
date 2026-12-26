import { fromConnect } from "connect/worker-steps";
import { Effect, Ref } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { Boxes } from "./box.ts";
import {
  describeRun,
  listTools,
  read,
  run,
  RUNNABLE,
  toolsInUse,
} from "./contracts.ts";
import { runTool } from "./running.ts";
import type { Ran } from "./running.ts";
import { TOOLS } from "./tools.ts";
import { Known } from "./trying.ts";

const knownNow = Known.use((known) =>
  Ref.get(known).pipe(Effect.map((all) => [...all.values()]))
);

export const toolsInUseLive = implement(toolsInUse, () =>
  Effect.gen(function* inUse() {
    yield* fromConnect;
    const all = yield* knownNow;
    return {
      tools: all.map(({ account, service, tool, works }) => ({
        account,
        name: tool,
        service,
        works,
      })),
    };
  })
);

export const listToolsLive = implement(listTools, () =>
  Effect.gen(function* listing() {
    const ready = yield* Boxes.use((boxes) => boxes.ready);
    const all = yield* knownNow;
    const accountsOf = (name: string) =>
      all
        .filter(({ tool }) => tool === name)
        .map(({ account, at, works }) => ({
          account,
          checked_at: new Date(at).toISOString(),
          works,
        }));
    const github = all.find(({ tool }) => !Object.hasOwn(TOOLS, tool));
    return {
      ready,
      tools: [
        ...(github === undefined
          ? []
          : [
              {
                accounts: accountsOf(github.tool),
                service: github.service,
                tool: github.tool,
              },
            ]),
        ...RUNNABLE.map((tool) => ({
          accounts: accountsOf(tool),
          service: TOOLS[tool].service,
          tool,
        })),
      ],
    };
  })
);

const resultOf = ({
  account,
  altered,
  code,
  cut,
  stderr,
  stdout,
  stopped,
}: Ran) => ({
  account,
  altered,
  cut,
  exit_code: code,
  stderr,
  stdout,
  stopped,
});

export const readLive = implement(read, (input) =>
  runTool({ ...input, mayChange: false }).pipe(Effect.map(resultOf))
);

export const runLive = implement(run, (input) =>
  Effect.gen(function* running() {
    yield* requirePersonApproval(run);
    return yield* runTool({ ...input, mayChange: true }).pipe(
      Effect.map(resultOf)
    );
  })
);

/** Whatever a line would not show: every blank but a plain space, and what has no shape at all. */
const HIDDEN = /[\p{C}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Z}/gu;

/** One argument as a person would type it, so that its ends and what is hidden in it show. */
const shown = (argument: string) =>
  /^[\w@%+=:,./-]+$/u.test(argument)
    ? argument
    : JSON.stringify(argument).replaceAll(
        HIDDEN,
        (hidden) => `\\u{${(hidden.codePointAt(0) ?? 0).toString(16)}}`
      );

export const describeRunLive = implementDescription(
  describeRun,
  ({ account, args, tool }: typeof run.input.Type) =>
    `Run ${[tool, ...args].map(shown).join(" ")} as the ${TOOLS[tool].serviceName} account ${shown(account)}`
);
