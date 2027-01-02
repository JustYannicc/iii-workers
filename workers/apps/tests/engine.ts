// The parts of iii a run goes through, standing in, shaped after harness 1.27.2 and llm-router 1.7.5
// as they answered on a scratch engine: the harness keeps a conversation and asks the worker, as the
// router would, for its next message, then makes the call it names.
import {
  AccountNotFound,
  ExactAccountRefused,
  getAccount,
  getAccountById,
} from "connect/contracts";
import { Effect, Layer, Logger, Schema } from "effect";
import type { Scope } from "effect";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type {
  IIIWorker,
  MemoryState,
  ObserveSource,
  Recognition,
} from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { notify } from "notify/contracts";
import type { Failure } from "notify/contracts";

import { getAgent } from "../src/automations/chat-agent.ts";
import type { ChatCounts } from "../src/automations/chat-counts.ts";
import { chatCountsLayer } from "../src/automations/chat-counts.ts";
import {
  getAutomation,
  listAutomations,
  onTrigger,
  runAutomation,
} from "../src/automations/contracts.ts";
import { functionsInfo } from "../src/automations/facts.ts";
import { automationFunctions } from "../src/automations/functions.ts";
import {
  appendEntry,
  approvalsPending,
  harnessDelete,
  harnessLinks,
  harnessSend,
  harnessStart,
  harnessStatus,
  harnessStop,
  getSession,
  sessionList,
  sessionMessages,
} from "../src/automations/harness.ts";
import type { Message } from "../src/automations/message.ts";
import { routerProviders } from "../src/automations/model.ts";
import { stream } from "../src/automations/provider-contracts.ts";
import type { Writer } from "../src/automations/provider-contracts.ts";
import { streamLive } from "../src/automations/provider.ts";
import { storeLayer } from "../src/automations/store.ts";
import type { Store } from "../src/automations/store.ts";
import { triggering, triggersLayer } from "../src/automations/triggers.ts";
import type { Triggers } from "../src/automations/triggers.ts";
import { settings } from "../src/settings.ts";

const Hooks = Schema.Struct({ function_id: Schema.String });
const Observed = Schema.Struct({
  function_id: Schema.String,
  id: Schema.String,
  target: Hooks,
});
/** A pre-call hook as agent-guard is one. */
const guard = defineFunction({
  description: "Judges a call before it is made.",
  id: "guard::on-pre-call",
  input: Schema.Json,
  output: Schema.Json,
});

const isOfRun = Schema.is(harnessSend.input);

/** One function, asked for a run's conversation and for a chat with an agent. */
const sending = defineFunction({
  description: "Starts a turn of a conversation.",
  id: harnessSend.id,
  input: Schema.Union([harnessStart.input, harnessSend.input]),
  output: harnessSend.output,
});

export interface World {
  /** Conversations the harness was asked to start, in order. */
  readonly sent: (typeof harnessSend.input.Type)[];
  /** The chats with an agent the harness was asked to start, in order. */
  readonly chats: (typeof harnessStart.input.Type)[];
  /** The functions the chats' agent profile lists, if it lists them; null where there is no profile. */
  agentMay: readonly string[] | "unlisted" | null;
  /** The lines written into conversations. */
  readonly lined: (typeof appendEntry.input.Type)[];
  readonly observed: { source: ObserveSource; id: string }[];
  /** The harness's hooks it asked for. */
  readonly hooks: ObserveSource[];
  /** Each conversation's messages, as `session::messages` answers them. */
  readonly messages: Map<string, readonly Message[]>;
  /** What `harness::status` says of every conversation; null for one that is gone. */
  status: typeof harnessStatus.output.Type;
  /** Whose the chats of runs are by now, where a message that names iii is refused. */
  moved: string | undefined;
  /** The conversations with a call that waits for a yes. */
  readonly held: string[];
  /** The conversations `harness::stop` was asked for. */
  readonly stopped: string[];
  /** The accounts connect has, of every service. */
  accounts: readonly string[];
  /** Whose id a name has, where it is not its own: the name of an account that was removed or renamed. */
  readonly nowCalled: Map<string, string>;
  /** The conversations `harness::delete-session-tree` was asked for, and what it answers. */
  readonly deleted: string[];
  deletes: "completed" | "deleting" | "failed";
  /** The side chats, each with the chat it was opened beside; null where they cannot be read. */
  besides: Map<string, string> | null;
  /** Whether the harness is away when it is asked to stop one. */
  stopAway: boolean;
  /** What the person was told. */
  readonly told: string[];
  /** The same as notify got it. */
  readonly notices: (typeof notify.input.Type)[];
  /** What happens while a run's conversation is being read. */
  whileReading: Effect.Effect<void, never, IIIWorker>;
  /** How often notify is not there before it is. */
  notifyAway: number;
  /** What notify fails with, when it does. */
  notifyFails: typeof Failure.Type | undefined;
  /** What it fails with first, one for each try. */
  readonly untold: (typeof Failure.Type)[];
  /** The model accounts that are set up. */
  providers: (typeof routerProviders.output.Type)["providers"];
  /** Whether the page asks for automations and starts them, whoever else calls: as most tests mean it. */
  onPage: boolean;
  /** What a call carries along from the turn it comes out of. */
  carried: Readonly<Record<string, string>> | undefined;
  /** When a chat was made, where it is not the first one of its id. */
  readonly madeAt: Map<string, number>;
  /** The chat above a helper's or a side chat's, by its id. */
  readonly above: Map<string, string>;
  /** Who the engine says makes the calls of this world. */
  caller: string;
  /** What the engine says of that caller's connection. */
  callerIs: Recognition;
  /** How often the harness is away before it takes a conversation. */
  away: number;
  /** What a model was asked, as text. */
  readonly prompts: string[];
  /** Which harness session-manager says runs a chat: none said, or null for no such chat. */
  runBy: string | null | undefined;
  /** What the worker logs outside any call: "Warn: …", one for each line. */
  readonly lines: string[];
  readonly state: MemoryState;
  /** What the engine's guard answers for every call; undefined where there is none. */
  guardSays: Schema.Json | undefined;
  /** Whether automations may only read and tell the person. */
  onlyReads: boolean;
  /** Whether the settings let automations start chats. */
  startsChats: boolean;
  /** Whether the worker's settings could not be read yet, so that it goes by the ones it ships. */
  settingsUnread: boolean;
  /** What a model answers a thinking step. */
  modelSays: Readonly<Record<string, string>>;
  /** Functions whose worker is away. */
  readonly gone: string[];
  /** Functions whose worker takes other arguments by now, with what it lists. */
  readonly changed: Map<string, Schema.Json>;
  /** Every call, the worker's and the test's own: whom it went to and what it held. */
  readonly handed: { readonly held: string; readonly to: string }[];
  /** The worker's wide events, as they go into the engine's log. */
  readonly wide: string[];
  /** The marks `mail::read` has. */
  marks: Readonly<Record<string, Schema.Json>>;
}

export const makeWorld = (state = withJournalScopes(memoryState())): World => ({
  agentMay: [],
  away: 0,
  chats: [],
  lined: [],
  lines: [],
  runBy: "iii",
  prompts: [],
  onPage: true,
  above: new Map(),
  madeAt: new Map(),
  carried: undefined,
  caller: "llm-router",
  callerIs: "recognised",
  guardSays: undefined,
  gone: [],
  changed: new Map(),
  modelSays: {},
  settingsUnread: false,
  marks: {},
  onlyReads: false,
  startsChats: true,
  held: [],
  messages: new Map(),
  observed: [],
  hooks: [],
  providers: [],
  handed: [],
  wide: [],
  moved: undefined,
  accounts: ["work"],
  nowCalled: new Map(),
  deleted: [],
  deletes: "completed",
  besides: new Map(),
  stopAway: false,
  stopped: [],
  told: [],
  notices: [],
  notifyAway: 0,
  notifyFails: undefined,
  untold: [],
  whileReading: Effect.void,
  sent: [],
  state,
  status: { status: "running" },
});

const FUNCTIONS = new Map<string, object>([
  [
    "mail::on-received",
    {
      private: true,
      request_schema: {
        properties: { at: {}, event_id: {}, message_id: {}, place: {} },
        required: ["at", "event_id"],
      },
    },
  ],
  [
    "mail::on-changed",
    {
      private: true,
      request_schema: {
        properties: { at: {}, event_id: {} },
        required: ["event_id"],
      },
    },
  ],
  [
    "jira::on-issue-changed",
    {
      private: true,
      request_schema: {
        properties: {
          account: {},
          at: {},
          event_id: {},
          issue_id: {},
          site: {},
          title: {},
        },
        required: ["account", "at", "event_id", "issue_id", "site"],
      },
    },
  ],
  [
    "notify::send",
    { metadata: { on_behalf: "sends_to_person" }, request_schema: {} },
  ],
  // As iii has them: none says anything of itself.
  ...[
    "harness::send",
    "harness::spawn",
    "session::set-harness",
    "codex::harness::turn",
    "kanban::ticket::start",
    "fp::pipe",
  ].map((id) => [id, { metadata: {}, request_schema: {} }] as const),
  ...(
    [
      ["gmail::messages::search", ["query"], ["account", "limit", "query"]],
      ["gmail::messages::read", ["id"], ["account", "id"]],
      ["jira::issues::get", ["key"], ["account", "key", "site"]],
      ["web::fetch", ["url"], ["url"]],
    ] as const
  ).map(
    ([id, required, names]) =>
      [
        id,
        {
          metadata: { read_only: true },
          request_schema: {
            additionalProperties: false,
            properties: Object.fromEntries(names.map((name) => [name, {}])),
            required,
          },
        },
      ] as const
  ),
  [
    "mail::list",
    {
      metadata: { read_only: true },
      request_schema: { additionalProperties: false, properties: {} },
    },
  ],
  [
    "mail::read",
    {
      request_schema: {
        additionalProperties: false,
        properties: { id: {} },
        required: ["id"],
      },
    },
  ],
]);

/** An id as connect makes them, the same for the same account. */
export const idOf = (account: string): string =>
  `00000000-0000-4000-8000-${Buffer.from(account).toString("hex").slice(0, 12).padStart(12, "0")}`;

const accountRow = (world: World, account: string, service: string) => ({
  account,
  account_id: idOf(world.nowCalled.get(account) ?? account),
  connected_at: "2026-01-01T00:00:00Z",
  default: true,
  display_name: account,
  identity: { id: "1", name: account },
  labels: [],
  scopes: [],
  service,
  services: [service],
  sign_in_url: "https://example.com/",
  status: "connected",
});

const standIns = (world: World) =>
  serve(
    implement(functionsInfo, ({ function_ids }) =>
      Effect.succeed({
        functions: function_ids.map((function_id) => {
          const known = world.gone.includes(function_id)
            ? undefined
            : FUNCTIONS.get(function_id);
          const now = world.changed.get(function_id);
          return known === undefined
            ? { error: "not_found", function_id }
            : {
                function_id,
                metadata: world.marks,
                ...known,
                ...(now !== undefined && { request_schema: now }),
              };
        }),
      })
    ),
    implement(routerProviders, () =>
      Effect.sync(() => ({ providers: world.providers }))
    ),
    implement(
      defineFunction({
        description: "One whole answer of a model.",
        id: "router::complete",
        input: Schema.Struct({ messages: Schema.Json, model: Schema.String }),
        output: Schema.Struct({
          message: Schema.Json,
          model: Schema.String,
          provider: Schema.String,
        }),
      }),
      ({ messages, model }) =>
        Effect.sync(() => {
          world.prompts.push(JSON.stringify(messages));
          return {
            message: {
              content: [
                { text: JSON.stringify(world.modelSays), type: "text" },
              ],
              model,
              provider: "p",
              role: "assistant",
              stop_reason: "end",
              timestamp: 0,
              usage: { input: 1, output: 1 },
            },
            model,
            provider: "p",
          };
        })
    ),
    implement(harnessStop, ({ session_id }) =>
      Effect.sync(() => {
        if (world.stopAway) {
          throw new Error("the harness is away");
        }
        world.stopped.push(session_id);
        return { stopping: true };
      })
    ),
    // One account by its name or its id, as connect answers it: its list has no ids.
    implement(
      defineFunction({
        description: "One connected account.",
        error: AccountNotFound,
        id: getAccount.id,
        input: getAccount.input,
        output: Schema.Json,
      }),
      ({ account = "", service }) =>
        world.accounts.includes(account)
          ? Effect.succeed(accountRow(world, account, service))
          : Effect.fail(
              new AccountNotFound({
                account,
                available: world.accounts,
                service,
                sign_in_url: "https://example.com/",
              })
            )
    ),
    implement(
      defineFunction({
        description: "One connected account, by its id.",
        error: ExactAccountRefused,
        id: getAccountById.id,
        input: getAccountById.input,
        output: Schema.Json,
      }),
      ({ account_id, service }) => {
        const row = world.accounts
          .map((account) => accountRow(world, account, service))
          .find((one) => one.account_id === account_id);
        return row === undefined
          ? Effect.fail(new ExactAccountRefused())
          : Effect.succeed(row);
      }
    ),
    implement(harnessLinks, ({ session_id }) =>
      Effect.succeed({ session_id: world.above.get(session_id) ?? session_id })
    ),
    implement(harnessDelete, ({ session_id }) =>
      Effect.sync(() => {
        world.deleted.push(session_id);
        return { status: world.deletes };
      })
    ),
    implement(notify, (input) =>
      Effect.gen(function* telling() {
        world.notices.push(input);
        const refusal = world.untold.shift();
        if (refusal !== undefined) {
          return yield* Effect.fail(refusal);
        }
        if (world.notifyFails !== undefined) {
          return yield* Effect.fail(world.notifyFails);
        }
        world.told.push(`${input.title}: ${input.body}`);
        return { chat: "own", message: "1" };
      })
    ),
    // A guard on this engine when the world says so; else nothing is held and nothing refused.
    implement(guard, () => Effect.sync(() => world.guardSays ?? null)),
    implement(
      defineFunction({
        description: "List observers.",
        id: "engine::observers::list",
        input: Hooks,
        output: Schema.Struct({ observers: Schema.Array(Observed) }),
      }),
      () =>
        Effect.sync(() => ({
          observers:
            world.guardSays === undefined
              ? []
              : [
                  {
                    function_id: "harness::hook::on-pre-call",
                    id: "guard",
                    target: { function_id: guard.id },
                  },
                ],
        }))
    ),
    implement(getAgent, () =>
      Effect.sync(() => {
        if (world.agentMay === null) {
          throw new Error("there is no such agent");
        }
        return world.agentMay === "unlisted"
          ? { functions_policy: {}, name: "Reader" }
          : { functions_policy: { allow: world.agentMay }, name: "Reader" };
      })
    ),
    implement(appendEntry, (input) =>
      Effect.sync(() => {
        world.lined.push(input);
        return { entry_id: input.entry_id };
      })
    ),
    implement(sending, (input) =>
      Effect.sync(() => {
        if (world.away > 0) {
          world.away -= 1;
          throw new Error("the harness is away");
        }
        if (world.moved !== undefined) {
          const refusal = {
            code: "harness_mismatch",
            harness: world.moved,
            message: "The session runs in another harness.",
            requested: "iii",
            ...(world.moved === "iii" && { pending: "acp-x" }),
          };
          throw new Error(`handler error: ${JSON.stringify(refusal)}`);
        }
        if (isOfRun(input)) {
          world.sent.push(input);
        } else {
          world.chats.push(input);
        }
        return { accepted: true };
      })
    ),
    implement(sessionList, ({ metadata }) =>
      Effect.sync(() => {
        if (world.besides === null) {
          throw new Error("the sessions cannot be listed");
        }
        const beside = [...world.besides].filter(
          ([, of]) => of === metadata.side_chat_of
        );
        return { sessions: beside.map(([session_id]) => ({ session_id })) };
      })
    ),
    implement(getSession, ({ session_id }) =>
      Effect.succeed(
        world.runBy === null
          ? null
          : {
              meta: {
                created_at: world.madeAt.get(session_id) ?? 1,
                ...(world.runBy !== undefined && { harness: world.runBy }),
              },
              session_id,
            }
      )
    ),
    implement(sessionMessages, ({ session_id }) =>
      Effect.gen(function* reading() {
        yield* world.whileReading;
        return {
          messages: (world.messages.get(session_id) ?? []).map((message) => ({
            message,
          })),
        };
      })
    ),
    // As the gate does: only the conversation it was asked about.
    implement(approvalsPending, ({ session_id }) =>
      Effect.sync(() => ({
        pending: world.held
          .filter((held) => held === session_id)
          .map((held) => ({ session_id: held })),
      }))
    ),
    implement(harnessStatus, () => Effect.sync(() => world.status))
  );

export const SETTINGS = {
  chatAgent: "automation-reader",
  chatTokens: 200_000,
  keepDays: 30,
  model: "",
  mostChatsOfAll: 6,
  mostChatsPerDay: 4,
  mostChatsPerRun: 3,
  mostRunsPerHour: 3,
  onlyReads: false,
  startsChats: true,
};

const ASKED_BY_PAGE = new Set([
  getAutomation.id,
  listAutomations.id,
  runAutomation.id,
]);

type Services = ChatCounts | IIIWorker | Scope.Scope | Store | Triggers;

/** The worker's automations on that world. Two of these on one `state` are a restart. */
export const onWorld = async <A, E>(
  world: World,
  use: Effect.Effect<A, E, Services>
): Promise<A> => {
  let atPage = false;
  const worker = Layer.mergeAll(
    automationFunctions,
    serve(streamLive),
    triggering
  ).pipe(
    Layer.provideMerge(triggersLayer),
    Layer.provideMerge(storeLayer),
    Layer.provideMerge(chatCountsLayer),
    Layer.provide(
      world.settingsUnread
        ? settings.layer
        : settings.of({
            ...SETTINGS,
            onlyReads: world.onlyReads,
            startsChats: world.startsChats,
          })
    ),
    Layer.provideMerge(standIns(world)),
    Layer.provideMerge(
      testLayer({
        caller: {
          get carried() {
            return world.carried;
          },
          get recognised() {
            return atPage ? "recognised" : world.callerIs;
          },
          get worker() {
            // A page of the console, as the engine names one.
            return atPage ? "browser:tab" : world.caller;
          },
        },
        // As the engine says it of a worker that is not there: no word of notify's own.
        intercept: ({ functionId, payload }, proceed) =>
          Effect.suspend(() => {
            world.handed.push({
              held: JSON.stringify(payload) ?? "",
              to: functionId,
            });
            if (world.onPage && ASKED_BY_PAGE.has(functionId)) {
              // The caller is read as the call begins, and nothing else runs until then.
              atPage = true;
              return proceed.pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    atPage = false;
                  })
                )
              );
            }
            if (functionId !== notify.id || world.notifyAway === 0) {
              return proceed;
            }
            world.notifyAway -= 1;
            return Effect.fail(
              new CallFailed({
                code: "function_not_found",
                functionId,
                message: "notify is not there",
              })
            );
          }),
        name: "apps",
        onEvent: (event) => {
          world.wide.push(JSON.stringify(event));
        },
        onObserve: ({ options, source }) => {
          if (source.function_id.startsWith("harness::hook::")) {
            world.hooks.push(source);
            return;
          }
          world.observed.push({ id: options.id ?? "", source });
        },
        state: world.state,
      })
    ),
    Layer.provideMerge(
      Logger.layer([
        Logger.make(({ logLevel, message }) => {
          world.lines.push(`${logLevel}: ${String(message)}`);
        }),
      ])
    )
  );
  return await Effect.runPromise(
    Effect.scoped(use.pipe(Effect.provide(worker)))
  );
};

/** The page starting one: what comes back opens the run. */
export const runByHand = (input: typeof runAutomation.input.Type) =>
  call(runAutomation, input).pipe(
    Effect.map(({ chat, run }) => {
      if (chat === undefined || run === undefined) {
        throw new Error("only the page gets a run's ids");
      }
      return { chat, run };
    })
  );

/** llm-router asking for a run's next message, as it asks any provider: what was written back. */
export const nextMessage = (session_id: string) =>
  Effect.gen(function* asking() {
    const written: unknown[] = [];
    let closed = false;
    const writer_ref: Writer = {
      close: async () => {
        closed = true;
        await Promise.resolve();
      },
      send: async (message) => {
        written.push(message);
        await Promise.resolve();
      },
    };
    const { ok } = yield* call(stream, {
      model: "automation",
      session_id,
      writer_ref,
    });
    return { closed, ok, written };
  });

/** What the engine does when something an automation watches happens. */
export const deliver = (observer: string, input: Schema.Json) =>
  call(onTrigger, { input }, { metadata: { __test_observer: observer } });
