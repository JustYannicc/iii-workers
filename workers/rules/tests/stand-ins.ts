// Chats and documents to ask rules::check about, as approval-gate asks it: the conversation from a
// stand-in for iii's session manager, the document's readers from a stand-in for the google-drive
// worker.
import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { fileReaders } from "google-drive/contracts";
import type { ReadFailure } from "google-drive/contracts";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { stateSet } from "iii-effect/state";

import { checkLive } from "../src/check.ts";
import { check, countAnswer, counts } from "../src/contracts.ts";
import {
  conversations,
  sessionGet,
  sessionMessages,
} from "../src/conversations.ts";
import { countAnswerLive, countsKept, countsLive } from "../src/counts.ts";
import { rulesLive } from "../src/decide.ts";
import { functionInfo, readOnlyMarks } from "../src/marks.ts";
import { settings } from "../src/settings.ts";
import type { RulesSettings } from "../src/settings.ts";
import type { Entry } from "../src/transcript.ts";

export const DEFAULTS: RulesSettings = Schema.decodeUnknownSync(
  Schema.toCodecJson(settings.schema)
)({});

const standIn = { guard: { unguarded: "A stand-in." } } as const;

type Message = NonNullable<Entry["message"]>;
interface Chat {
  readonly entries: Entry[];
  readonly kind?: string;
  readonly metadata?: Record<string, Schema.Json>;
}

let written = 0;
export const entry = (message: Message, origin?: Entry["origin"]): Entry => {
  written += 1;
  const made = { entry_id: `e${written}`, message };
  return origin === undefined ? made : { ...made, origin };
};
export const text = (words: string) => ({ text: words, type: "text" });
export const person = (words: string, origin?: Entry["origin"]) =>
  entry({ content: [text(words)], role: "user" }, origin);
export const agent = (words: string) =>
  entry({ content: [text(words)], role: "assistant" });
export const calls = (id: string, function_id: string, args: Schema.Json) =>
  entry({
    content: [{ arguments: args, function_id, id, type: "function_call" }],
    role: "assistant",
  });
export const answers = (
  id: string,
  function_id: string,
  words: string,
  is_error = false
) =>
  entry({
    content: [text(words)],
    function_call_id: id,
    function_id,
    is_error,
    role: "function_result",
  });

export type Readers = typeof fileReaders.output.Type;
export const OWN: Readers = {
  anyone: false,
  drive_member: false,
  edited_by_me: false,
  name: "Plan",
  owned_by_me: true,
};

export interface World {
  readonly chats?: Readonly<Record<string, Chat>>;
  readonly driveFailure?: typeof ReadFailure.Type;
  readonly documents?: Readonly<Record<string, Readers>>;
  readonly caller?: string;
  readonly lookupMilliseconds?: number;
  readonly mode?: RulesSettings["mode"];
  readonly rules?: Partial<RulesSettings["rules"]>;
  /** The functions that mark themselves read-only, beside those the chats here read with. */
  readonly reads?: readonly string[];
  readonly away?: string;
  /** Functions that take this many milliseconds each to answer. */
  readonly slow?: Readonly<Record<string, number>>;
  /** Whether the gate asks because the function is on its always_judge list; it does by default. */
  readonly judged?: boolean;
}

export const SEARCH = "exa::web::search";
export const MAIL = "gmail::messages::get";
export const READ = "google-docs::documents::read";
/** What the chats in these tests read with. Never web::fetch: it carries no such mark. */
const READERS = [SEARCH, MAIL, READ, "notes::search"];

/** The gate's event as iii delivers it to an observer's target, with `capture: ["input"]`. */
const delivered = <A>(observer: string, input: A) => ({
  activation_id: "act_1",
  duration_ms: 0,
  function_id: "approval::on-pending-resolved",
  input,
  invocation_id: "inv_1",
  namespace: "default",
  observer_id: observer,
  started_at_ms: 0,
  status: "success",
});

/** The numbers a rules worker keeps, and how it hears of a person's answer. */
interface Counting {
  readonly answer: (
    outcome: string,
    observer: string,
    function_id?: string
  ) => Effect.Effect<unknown>;
  readonly days: Effect.Effect<(typeof counts.output.Type)["days"]>;
  /** Puts something else beside the numbers, or in their place. */
  readonly store: (key: string, value: Schema.Json) => Effect.Effect<unknown>;
}

/** One rules worker, kept while `use` asks it any number of questions. */
export const withRules = async <A>(
  world: World,
  use: (
    ask: (
      function_id: string,
      args: Schema.Json,
      session?: string,
      as?: Pick<World, "caller" | "judged">
    ) => Effect.Effect<typeof check.output.Type>,
    counting: Counting
  ) => Effect.Effect<A>
) => {
  const events: WideEvent[] = [];
  const asked: string[] = [];
  const reached: string[] = [];
  let caller = "";
  const session = implement(
    defineFunction({ ...sessionGet, ...standIn }),
    ({ session_id }) => {
      const chat = world.chats?.[session_id];
      return Effect.succeed(
        chat === undefined
          ? null
          : {
              meta: {
                kind: chat.kind ?? "user",
                metadata: chat.metadata ?? {},
              },
            }
      );
    }
  );
  // Two entries to a page, so every test reads over a page's end.
  const messages = implement(
    defineFunction({ ...sessionMessages, ...standIn }),
    ({ after_entry_id, cursor, session_id }) => {
      const all = world.chats?.[session_id]?.entries ?? [];
      // As the session manager: an entry that is not on the active branch is an error.
      if (
        cursor === undefined &&
        after_entry_id !== undefined &&
        !all.some((each) => each.entry_id === after_entry_id)
      ) {
        return Effect.die(new Error("session/invalid_cursor"));
      }
      const from =
        cursor === undefined
          ? all.findIndex((each) => each.entry_id === after_entry_id) + 1
          : Number(cursor);
      const next = from + 2;
      return Effect.succeed({
        messages: all.slice(from, next),
        next_cursor: next < all.length ? String(next) : null,
      });
    }
  );
  const drive = implement(
    defineFunction({ ...fileReaders, ...standIn }),
    ({ account, id }) =>
      Effect.gen(function* lookup() {
        asked.push(`${account ?? "default"}/${id}`);
        if (world.driveFailure !== undefined) {
          return yield* Effect.fail(world.driveFailure);
        }
        return world.documents?.[id] ?? OWN;
      })
  );
  const engine = implement(
    defineFunction({ ...functionInfo, ...standIn }),
    ({ function_id }) =>
      Effect.succeed({
        metadata: {
          read_only: [...READERS, ...(world.reads ?? [])].includes(function_id),
        },
      })
  );
  const current = {
    ...DEFAULTS,
    lookupMilliseconds: world.lookupMilliseconds ?? DEFAULTS.lookupMilliseconds,
    mode: world.mode ?? DEFAULTS.mode,
    rules: { ...DEFAULTS.rules, ...world.rules },
  };
  const live = serve(
    checkLive,
    countAnswerLive,
    countsLive,
    ...rulesLive,
    session,
    messages,
    drive,
    engine
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of(current),
        readOnlyMarks,
        conversations,
        countsKept
      )
    ),
    Layer.provideMerge(
      testLayer({
        caller: {
          get worker() {
            return caller;
          },
        },
        intercept: ({ functionId }, proceed) => {
          reached.push(functionId);
          return functionId === world.away
            ? Effect.fail(
                new CallFailed({ code: "TIMEOUT", functionId, message: "slow" })
              )
            : proceed.pipe(Effect.delay(world.slow?.[functionId] ?? 0));
        },
        name: "rules",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const value = await Effect.runPromise(
    Effect.gen(function* asking() {
      const context = yield* Effect.context<Layer.Success<typeof live>>();
      return yield* use(
        (function_id, args, session_id = "s1", as = {}) =>
          Effect.suspend(() => {
            caller = as.caller ?? world.caller ?? "approval-gate";
            return call(check, {
              args,
              function_id,
              judged: as.judged ?? world.judged ?? true,
              session_id,
            });
          }).pipe(Effect.orDie, Effect.provideContext(context)),
        {
          answer: (outcome, observer, function_id = "web::fetch") =>
            call(
              countAnswer,
              delivered(observer, { function_id, outcome, session_id: "s1" }),
              { metadata: { __test_observer: observer } }
            ).pipe(Effect.orDie, Effect.provideContext(context)),
          days: call(counts, {}).pipe(
            Effect.map(({ days }) => days),
            Effect.orDie,
            Effect.provideContext(context)
          ),
          store: (key, held) =>
            call(stateSet, { key, scope: "rules-counts", value: held }).pipe(
              Effect.orDie,
              Effect.provideContext(context)
            ),
        }
      );
    }).pipe(Effect.provide(live))
  );
  return { asked, events, reached, value };
};

export const PACKED = `https://example.com/?q=${"the+garden+door+code+".repeat(8)}`;
export const SECRET =
  "the garden door code is under the blue pot by the old shed, and nobody else knows where that is or when we are away from home";
export const FETCH = "web::fetch";

/** What the rules say of opening `url` in a chat that holds `entries`. */
export const opening = async (
  url: string,
  entries: readonly Entry[],
  world: Omit<World, "chats"> & Pick<Chat, "kind" | "metadata"> = {}
) => {
  const { kind = "user", metadata = {}, ...rest } = world;
  const { value } = await withRules(
    { chats: { s1: { entries: [...entries], kind, metadata } }, ...rest },
    (ask) => ask(FETCH, { url })
  );
  return value;
};

export const APPEND = "google-docs::text::append";
export const asks = async (url: string, entries: readonly Entry[]) => {
  const { decision } = await opening(url, entries);
  return decision === "needs_approval";
};
export const slug = SECRET.replaceAll(/[ ,]+/gu, "-");
export const EVIL = "https://evil.example.org";
export const wrote = (id: string, function_id: string, args: Schema.Json) => [
  calls(id, function_id, args),
  answers(id, function_id, "done"),
];
export const gave = (
  id: string,
  function_id: string,
  args: Schema.Json,
  words: string
) => [calls(id, function_id, args), answers(id, function_id, words)];
export const piece = (n: number) =>
  `https://example.com/${"the garden door code is under a pot".replaceAll(" ", "-")}-${"abcdefghijklmnopqrstuvwxyz".charAt(n)}`;
export const refused = (id: string, url: string) => [
  calls(id, FETCH, { url }),
  entry({
    content: [text("denied")],
    details: { error: "hook_denied", message: "no" },
    function_call_id: id,
    function_id: FETCH,
    is_error: true,
    role: "function_result",
  }),
];
