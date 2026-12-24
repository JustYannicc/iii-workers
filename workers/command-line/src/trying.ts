// Whether each tool works with each connected account, found out by the tool itself: a small read
// it makes as that account. Connect's page names a tool on an account's line only from this.
import { accountChanged, getAccount, listAccounts } from "connect/contracts";
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Ref,
  Schedule,
  Schema,
} from "effect";
import {
  call,
  defineFunction,
  implement,
  observe,
  sayingChanges,
} from "iii-effect";

import { Boxes } from "./box.ts";
import { checkTools, RUNNABLE } from "./contracts.ts";
import type { ToolName } from "./contracts.ts";
import { runTool } from "./running.ts";
import { settings } from "./settings.ts";
import { TOOLS } from "./tools.ts";

export interface Tried {
  readonly account: string;
  readonly at: number;
  readonly service: string;
  readonly tool: string;
  readonly works: boolean;
}

const keyOf = ({ account, tool }: Pick<Tried, "account" | "tool">) =>
  `${tool} ${account}`;

export class Known extends Context.Service<
  Known,
  Ref.Ref<ReadonlyMap<string, Tried>>
>()("command-line/Known") {}
export const knownLive = Layer.effect(
  Known,
  Ref.make<ReadonlyMap<string, Tried>>(new Map())
);

const remember = (tried: Tried) =>
  Known.use((known) =>
    Ref.update(known, (before) => new Map(before).set(keyOf(tried), tried))
  );

/** Keeps of a tool only what is about an account that is still there. */
const forgetOthers = (tool: string, accounts: readonly string[]) =>
  Known.use((known) =>
    Ref.update(
      known,
      (before) =>
        new Map(
          [...before].filter(
            ([, one]) => one.tool !== tool || accounts.includes(one.account)
          )
        )
    )
  );

/** Whether the tool answers as the account; undefined when it could not be asked at all. */
const answers = (tool: ToolName, account: string) =>
  runTool({ account, args: TOOLS[tool].check, mayChange: false, tool }).pipe(
    Effect.map(({ answered, code }) => code === 0 && answered > 0),
    // Swallowed on purpose: what became of each try is what the lists say, and its own event.
    Effect.catchTags({
      AccountNotFound: () => Effect.succeed(undefined),
      ServiceUnavailable: () => Effect.succeed(undefined),
      SignInRequired: () => Effect.succeed(false),
      ToolNotRun: ({ reason }) =>
        Effect.succeed(
          reason === "not_set_up" || reason === "not_listed" ? undefined : false
        ),
    })
  );

const tryAs = (tool: ToolName, account: string) =>
  Effect.gen(function* tryingAs() {
    const works = yield* answers(tool, account);
    if (works !== undefined) {
      const at = yield* Clock.currentTimeMillis;
      const { service } = TOOLS[tool];
      yield* remember({ account, at, service, tool, works });
    }
  });

/** The names of a service's accounts. */
const accountsOf = (service: string) =>
  call(listAccounts, { service }).pipe(
    Effect.map(({ accounts }) => accounts.map(({ account }) => account))
  );

/** gh, which iii's own github worker runs, with the sign-in connect hands that worker. */
const GH = { service: "github", tool: "gh" } as const;
const githubApi = defineFunction({
  description: "Calls GitHub through gh; served by iii's github worker.",
  id: "github::api",
  input: Schema.Struct({ jq: Schema.String, path: Schema.String }),
  output: Schema.Struct({ value: Schema.Unknown }),
  readOnly: true,
});

/** Whether gh answers as the account connect hands to iii's github worker: its default one. */
const tryGh = Effect.gen(function* tryingGh() {
  const account = yield* call(getAccount, { service: GH.service });
  const { value } = yield* call(
    githubApi,
    { jq: "{login}", path: "user" },
    { timeout: "40 seconds" }
  );
  const login = Schema.decodeUnknownOption(
    Schema.Struct({ login: Schema.String })
  )(value);
  yield* forgetOthers(GH.tool, [account.account]);
  yield* remember({
    ...GH,
    account: account.account,
    at: yield* Clock.currentTimeMillis,
    works:
      Option.isSome(login) &&
      login.value.login.toLowerCase() === account.identity?.name.toLowerCase(),
  });
}).pipe(
  // No GitHub account, or no github worker: gh is not one of the tools here.
  Effect.catch(() => forgetOthers(GH.tool, []))
);

/** Tries the tools of one service, or of all, as each of its accounts. Answers how many it tried. */
const tryTools = (service?: string) =>
  Effect.gen(function* trying() {
    let tried = 0;
    if (service === undefined || service === GH.service) {
      yield* tryGh;
      tried += 1;
    }
    const mine = RUNNABLE.filter(
      (tool) => service === undefined || TOOLS[tool].service === service
    );
    if (mine.length === 0) {
      return tried;
    }
    if (!(yield* Boxes.use(({ ready }) => ready))) {
      // Nothing runs here now, so no account's line may name one of these.
      for (const tool of mine) {
        yield* forgetOthers(tool, []);
      }
      return tried;
    }
    for (const tool of mine) {
      const accounts = yield* accountsOf(TOOLS[tool].service).pipe(
        sayingChanges(
          `asking which ${TOOLS[tool].serviceName} accounts there are`
        ),
        Effect.option
      );
      if (Option.isSome(accounts)) {
        yield* forgetOthers(tool, accounts.value);
        for (const account of accounts.value) {
          yield* tryAs(tool, account);
          tried += 1;
        }
      }
    }
    return tried;
  });

export const checkToolsLive = implement(checkTools, ({ input }) =>
  tryTools(input?.service).pipe(Effect.map((tried) => ({ tried })))
);

/** How often the timer looks whether a check is due, so a changed setting counts soon. */
const LOOK_EVERY = "10 minutes";

/** Tries every tool at start, whenever an account changes, and every `check_hours`. */
export const tryingLive = Layer.effectDiscard(
  Effect.gen(function* keepTrying() {
    yield* Effect.forkScoped(
      observe(
        { capture: ["input"], function_id: accountChanged.id },
        checkTools,
        { id: checkTools.id }
      ).pipe(
        sayingChanges("observing connect's account changes"),
        Effect.retry(Schedule.spaced("30 seconds"))
      )
    );
    yield* Effect.forkScoped(
      Effect.gen(function* onTimer() {
        let last: number | undefined;
        let could = false;
        for (;;) {
          const { check_hours } = yield* settings.get;
          const now = yield* Clock.currentTimeMillis;
          // An image that went or came is known soon, whatever the setting says.
          const can = yield* Boxes.use(({ ready }) => ready);
          const due =
            last === undefined ||
            can !== could ||
            (check_hours > 0 && now - last >= check_hours * 3_600_000);
          if (due) {
            last = now;
            could = can;
            yield* call(checkTools, {}, { timeout: "1 hour" }).pipe(
              sayingChanges("trying the command-line tools"),
              Effect.ignore
            );
          }
          yield* Effect.sleep(LOOK_EVERY);
        }
      })
    );
  })
);
