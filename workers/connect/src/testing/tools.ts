// Testing a worker that calls its service's own tools (`connect/testing`), without an engine,
// connect or the service: connect::call-tool as connect runs it, against a stand-in of the service's
// MCP server (tool-server.ts), and a run of a function for every step at which the service may ask
// the person first.
import { isDeepStrictEqual } from "node:util";

import { Effect, Layer, Redacted, Result, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { call, CurrentInvocation, implement, serve } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { boundOf, PublicUrl, suiteOf } from "../accounts.ts";
import type { AccountRecord } from "../accounts.ts";
import {
  callTool,
  request,
  requestExact,
  requestSecret,
} from "../contracts.ts";
import type { Service } from "../contracts.ts";
import { notOwner, requestRefused, signInRequired } from "../failures.ts";
import { knowService, nameOf, say } from "../said.ts";
import { defaults, settings } from "../settings.ts";
import { callAs } from "../tool-call.ts";
import { ToolCounts } from "../tool-counts.ts";
import { QuestionOpen, ToolNotListed } from "../tool-failures.ts";
import type { Tools } from "../tool-kit.ts";
import { NO_QUESTIONS, Questions } from "../tool-questions.ts";
import { ToolSignIns } from "../tool-sign-in.ts";
import type { ToolSignIn } from "../tool-sign-in.ts";
import type { PublishedTools } from "./tool-schemas.ts";
import { toolServer } from "./tool-server.ts";
import type { ToolReply } from "./tool-server.ts";

/** One call a function made, and the account it named. */
export interface ToolSent extends Pick<
  typeof callTool.input.Type,
  "arguments" | "tool"
> {
  readonly account: string | undefined;
  /** Whether what it says had to be so then (the kit's `fresh`). */
  fresh?: true;
}

export interface ToolStandInOptions {
  /** What the service answers a call, `nth` counting from 1. */
  readonly answer: (call: ToolSent, nth: number) => ToolReply;
  /** Whether the service asks the person before it runs this call: it then does nothing. */
  readonly asks?: (call: ToolSent) => boolean;
  /** Whether connect's description of the service names this tool by now; it does unless given. */
  readonly isListed?: (tool: string) => boolean;
  /** The worker whose service it is: the functions under test unless given. */
  readonly owner?: string;
  /** The service's published schemas, which every call is held to. */
  readonly published: PublishedTools;
  readonly tools: Tools;
}

const TOKEN = "a-stand-in-token-of-tools";
const IIIS_ADDRESS = "https://iii.example.com";

const COUNTS_NOTHING = ToolCounts.of({
  add: () => Effect.succeed(undefined),
  today: () =>
    Effect.succeed({
      accounts: {},
      date: "2026-01-01",
      renewsAt: "2026-01-02T00:00:00.000Z",
      total: 0,
    }),
});

const recordOf = (service: Service, account: string): AccountRecord => ({
  account,
  connected_at: "2026-01-01T00:00:00.000Z",
  identity: { id: "1", name: "someone@example.com" },
  on: { [service.id]: boundOf(service) },
  scopes: [],
  service: suiteOf(service),
  status: "connected",
});

/**
 * `door` serves connect::call-tool beside the worker's functions; `sent` lists what they called,
 * and `faults` what the service's schemas do not take, in a call or in the test's own answer:
 * assert that it is empty.
 */
export const toolStandIn = ({
  answer,
  asks = () => false,
  isListed = () => true,
  owner = "test-worker",
  published,
  tools: { service },
}: ToolStandInOptions) => {
  knowService(service);
  const sent: ToolSent[] = [];
  const faults: string[] = [];
  const again = (record: AccountRecord) =>
    signInRequired({
      account: record.account,
      reason: say("tools.sign-in-ended", { service: nameOf(service) }),
      service: service.id,
      sign_in_url: `${IIIS_ADDRESS}/connect/start`,
    });
  const handler = (input: typeof callTool.input.Type) =>
    Effect.gen(function* standInHandler() {
      const { tools } = service.api;
      const caller = (yield* CurrentInvocation)?.caller?.worker;
      if (input.service !== service.id || caller !== owner) {
        return yield* notOwner(input.service);
      }
      if (
        tools === undefined ||
        !tools.names.includes(input.tool) ||
        !isListed(input.tool)
      ) {
        return yield* new ToolNotListed({ service: service.name });
      }
      const one: ToolSent = {
        account: input.account,
        arguments: input.arguments,
        tool: input.tool,
      };
      if (input.fresh === true) {
        one.fresh = true;
      }
      if (asks(one)) {
        return yield* new QuestionOpen({
          number: QUESTION,
          service: service.name,
        });
      }
      sent.push(one);
      const record = recordOf(service, input.account ?? "work");
      const signIn: ToolSignIn = {
        id: "one",
        madeFor: { service: service.id, url: tools.url },
        token: Redacted.make(TOKEN),
      };
      const nth = sent.length;
      const server = toolServer({ answer: () => answer(one, nth), published });
      const answered = yield* callAs(
        service,
        tools,
        { again: Effect.succeed(record), record },
        input,
        { out: false }
      ).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(FetchHttpClient.Fetch, server.fetch),
        Effect.provideService(ToolSignIns, {
          current: () => Effect.succeed(signIn),
          ended: (_service, ended) => Effect.succeed(again(ended)),
          renewed: (_service, refused) => Effect.fail(again(refused)),
        }),
        Effect.result
      );
      faults.push(...server.faults);
      return yield* Effect.fromResult(answered);
    }).pipe(
      Effect.provide(settings.of(defaults)),
      Effect.provideService(PublicUrl, {
        get: Effect.succeed(IIIS_ADDRESS),
        tailnet: Effect.succeed(IIIS_ADDRESS),
      }),
      Effect.provideService(Questions, NO_QUESTIONS),
      Effect.provideService(ToolCounts, COUNTS_NOTHING)
    );
  return { door: serve(implement(callTool, handler)), faults, sent };
};

/** What a test runs a function on: its worker's layer with the stand-in's `door` in it. */
export interface ToolWorld {
  readonly run: <A, E>(
    effect: Effect.Effect<A, E, IIIWorker>
  ) => Promise<Result.Result<A, E>>;
}

export interface EveryStep extends Omit<ToolStandInOptions, "asks"> {
  /**
   * The worker's functions with this door, its switch on: made anew for each step. The door serves
   * connect::request and its kin too, so the world leaves those to it.
   */
  readonly world: (door: Layer.Layer<never, never, IIIWorker>) => ToolWorld;
}

/** How one function is run, where calling it plainly is not enough. */
export interface Asked<I, O, E> {
  /**
   * How it is called; plainly unless given. For a function that waits for the person's approval, a
   * call the test's gate lets through.
   */
  readonly calling?: (
    contract: FunctionSpec<I, O, E>,
    input: I
  ) => Effect.Effect<O, E | CallFailed, IIIWorker>;
  /**
   * For a function that refuses every call on this way for now, before it calls any tool: which of
   * its failures that is. It is held to it, so the day it goes further this fails, and it has to be
   * asked at each step like any other.
   */
  readonly refuses?: (failure: E | CallFailed) => boolean;
}

/** Whether a repeat is the call it repeats: its tool, its account and its arguments. */
const isSame = (a: ToolSent, b: ToolSent): boolean => isDeepStrictEqual(a, b);

/** A path no worker asks for, by which the run finds out who serves connect::request. */
const ASKS_WHO = "/who-serves-connect-request";

/** A stand-in with connect's ways to the API beside it: each refuses, and is written down. */
const withoutApi = (options: ToolStandInOptions) => {
  const stand = toolStandIn(options);
  const toApi: string[] = [];
  const refuse = (path: string) => {
    toApi.push(path);
    return Effect.fail(requestRefused(say("testing.no-api")));
  };
  const door = Layer.mergeAll(
    stand.door,
    serve(
      implement(request, ({ path }) => refuse(path)),
      implement(requestExact, ({ path }) => refuse(path)),
      implement(requestSecret, ({ path }) => refuse(path))
    )
  );
  /** What the run did past the tools, or that it cannot be told: asked after the run. */
  const problems = async ({ run }: ToolWorld): Promise<readonly string[]> => {
    const asked = [...new Set(toApi)];
    const service = options.tools.service.id;
    await run(call(request, { method: "GET", path: ASKS_WHO, service }));
    if (toApi.at(-1) !== ASKS_WHO) {
      return [
        "runs in a world that serves connect::request itself, so its use of the API is not seen: leave it to the door",
      ];
    }
    return [
      ...stand.faults,
      ...asked.map(
        (path) =>
          `asks the service's API (${path}) on its way through the tools, which replace it, a read included`
      ),
    ];
  };
  return { ...stand, door, problems };
};

/** The number the stand-in's questions wait under. */
const QUESTION = `q_${"0".repeat(31)}1`;
const isQuestion = Schema.is(QuestionOpen);

/** Runs the function with a question before its call number `step`, and again once it is answered. */
const askedAt = async <I, O, E extends { readonly message: string }>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  { calling = call, world, ...options }: EveryStep & Asked<I, O, E>,
  step: number
): Promise<readonly string[]> => {
  let calls = 0;
  let asked: ToolSent | undefined;
  const stand = withoutApi({
    ...options,
    asks: (each) => {
      calls += 1;
      if (asked !== undefined || calls !== step) {
        return false;
      }
      asked = each;
      return true;
    },
  });
  const made = world(stand.door);
  const found: string[] = [];
  const stopped = await made.run(calling(contract, input));
  // Only the question itself, as the function's failure, lets the call wait for its person.
  if (!Result.isFailure(stopped) || !isQuestion(stopped.failure)) {
    found.push(
      `keeps the question of step ${step} to itself, so nobody is asked: let QuestionOpen be the function's failure`
    );
  }
  const before = stand.sent.length;
  const again = await made.run(calling(contract, input));
  if (Result.isFailure(again)) {
    found.push(
      `fails when it is run again after question ${step}: ${again.failure.message}`
    );
  } else if (
    !stand.sent
      .slice(before)
      .some((each) => asked !== undefined && isSame(each, asked))
  ) {
    found.push(
      `does not make the call of step ${step} again as it was, so the person's yes is for nothing`
    );
  }
  const { marks } = options.tools;
  if (stand.sent.filter(({ tool }) => marks[tool] === "once").length > 1) {
    found.push(
      `does a once tool twice when the service asks at step ${step}: make it the last call, and alone`
    );
  }
  return [...(await stand.problems(made)), ...found];
};

/**
 * Runs a function once as it is, then once for every tool call it made with the service asking the
 * person before that call, and the function run again from its start once they agreed, as it is on
 * an engine. Throws when a tool marked `once` is done twice, when the function keeps a question to
 * itself, when the second run does not make the call the person agreed to, when it asks the
 * service's API at all, or when it calls no tool. It sees what this input makes the function do.
 * `pnpm check:worker` wants it for every function that calls tools. Answers how many steps there were.
 */
export const askedAtEveryStep = async <
  I,
  O,
  E extends { readonly message: string },
>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  options: EveryStep & Asked<I, O, E>
): Promise<number> => {
  const { calling = call, refuses, world, ...standIn } = options;
  const plain = withoutApi(standIn);
  const made = world(plain.door);
  const first = await made.run(calling(contract, input));
  const problems = [...(await plain.problems(made))];
  if (refuses !== undefined) {
    if (
      plain.sent.length > 0 ||
      Result.isSuccess(first) ||
      !refuses(first.failure)
    ) {
      problems.push(
        "no longer refuses before it calls any tool: ask it at each step, without `refuses`"
      );
    }
  } else if (Result.isFailure(first)) {
    problems.push(
      `fails before any question (its log says why): ${first.failure.message}`
    );
  } else if (plain.sent.length === 0) {
    problems.push("calls no tool here: is its switch on?");
  } else {
    // Each step on a worker of its own.
    const steps = plain.sent.map((_, index) => index + 1);
    const found = await Promise.all(
      steps.map(async (step) => await askedAt(contract, input, options, step))
    );
    problems.push(...found.flat());
  }
  if (problems.length > 0) {
    throw new Error(`${contract.id}: ${problems.join("; ")}`);
  }
  return plain.sent.length;
};
