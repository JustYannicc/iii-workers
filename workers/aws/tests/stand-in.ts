// The worker on a test worker, with connect standing in as a connect that signs in to AWS: it
// answers connect::request for the access portal and for AWS's managed MCP server, both written
// from AWS's documented shapes (Portal API Reference: ListAccounts, ListAccountRoles; MCP's
// Streamable HTTP transport). No engine, no connect, no AWS, no credential anywhere.
import {
  AccountNotFound,
  deviceStart,
  deviceState,
  SignInFailed,
  getAccount,
  listAccounts as listConnected,
  ServiceUnavailable,
  signIn as connectSignIn,
  SignInRequired,
  UnknownService,
  request,
} from "connect/contracts";
import { Effect, Layer, Predicate, Schema } from "effect";
import type { Json, JsonObject } from "effect/Schema";
import { TestClock } from "effect/testing";
import {
  CallFailed,
  call,
  CurrentInvocation,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { GateStandIn } from "person-approval/testing";

import { checkJob } from "../src/check-contract.ts";
import { checkerLive, takenOverAtStart } from "../src/check.ts";
import { SCOPE } from "../src/choices.ts";
import type { Reply, Sent } from "../src/connect.ts";
import { onAccountsChanged, runScript } from "../src/contracts.ts";
import type { Approval } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

export interface FakeAccount {
  readonly id: string;
  readonly name: string;
  readonly roles: readonly string[];
}

/** A sign-in as connect keeps it: a rename changes its name, never its id or when it connected. */
export interface FakeSignIn {
  name: string;
  /** The account's own id; undefined is a connect from before ids. */
  id: string | undefined;
  connectedAt: string;
  /** What the portal assigns this sign-in, when not `Fake.accounts`. */
  accounts?: FakeAccount[];
}

/** The id connect gave the sign-in `work`. */
export const WORK_ID = "0b6c1d52-3f0e-4c57-9a41-6f2f0c7d1a10";

/** What the fake MCP server answers a tools/call with, by tool name. */
export type ToolAnswer = (
  args: JsonObject
) =>
  | { readonly result: Json }
  | { readonly error: { readonly code: number; readonly message: string } };

export interface Fake {
  /** The accounts the portal assigns, changeable between calls. */
  accounts: FakeAccount[];
  /** How many accounts the portal puts on one page. */
  pageSize: number;
  /** Answer tools/call as an event stream rather than JSON. */
  stream: boolean;
  tools: Record<string, ToolAnswer>;
  /** connect does not know AWS: every request is refused as an unknown service. */
  unknown: boolean;
  /** The MCP request (by method) connect answers with ServiceUnavailable, as when it gives up. */
  unavailableAt: string | undefined;
  /** The reason connect gives when it answers ServiceUnavailable. */
  unavailableReason: string;
  /** The id of connect's phrase for that reason. */
  unavailableSaid: string;
  /** Whether connect marks that failure as one of which nothing went out. */
  isUnsent: boolean;
  /** The status Connect reports even when the listing is cached. */
  needsSignIn: boolean;
  /** The reason connect gives when every request needs the person to sign in again, if it does. */
  signInAgain: string | undefined;
  /** The engine's failure code for the call that carries tools/call, as if connect never answered. */
  toolCallFails: string | undefined;
  /** An HTTP status AWS's front end answers tools/call with instead of the tool's answer. */
  toolCallStatus: number | undefined;
  /** AWS refuses the role when a session lists its tools (an access check). */
  listRefused: boolean;
  /** How many of the next aws::on-accounts-changed calls the engine fails. */
  raiseFails: number;
  /** The sign-ins connect has; the first is the default. */
  signIns: FakeSignIn[];
  /** How often connect was asked which account a name is (connect::accounts::get). */
  lookups: number;
  /** Called with each request connect is asked for, before it is answered. */
  whenAsked: ((sent: Sent) => void) | undefined;
  /** Called before the state worker answers a call; a true answer is the engine failing it. */
  stateFails: (functionId: string, key: string) => boolean;
}

const SESSION = "session-7";

/** The harness's session for calls an agent makes. */
export const AGENT_SESSION = "agent-session-1";
/** Calls as an agent's turn makes them: the harness names its session on each. */
export const fromAgent = { metadata: { __harness_session: AGENT_SESSION } };

/** The harness's turn, as the invocation a released call is made from. */
const HARNESS_TURN = {
  caller: undefined,
  functionId: "harness::turn",
  invocationId: "turn-1",
  within: undefined,
};

/**
 * A call as the harness makes it for an agent: from inside one of its invocations (so the callee
 * sees the harness as its caller), with the session stamp. The stand-in's worker is the harness
 * unless `worker` names another.
 */
export const agentCall = <I, O, E>(spec: FunctionSpec<I, O, E>, input: I) =>
  call(spec, input, fromAgent).pipe(
    Effect.provideService(CurrentInvocation, HARNESS_TURN)
  );

/** An approval as the agent's call of aws::script::run carries it: the contract's JSON form. */
export const asCalled = (approval: Approval) =>
  Schema.encodeSync(runScript.json.input)(approval);

/**
 * A person allows an agent's call of `functionId` with exactly `approval` in approval-gate, in a
 * session (the agent's unless given): the gate keeps a receipt for it.
 */
const allowIn =
  (gate: GateStandIn) =>
  (approval: Approval, functionId: string, session: string = AGENT_SESSION) => {
    gate.decide("person_allows", session, functionId, asCalled(approval));
  };

const json = (
  body: Json,
  status = 200,
  headers: Record<string, string> = {}
): Reply => ({
  account: "work",
  body,
  content_type: "application/json",
  headers,
  status,
});

/** The access portal, paged as AWS pages it. */
const portal = (fake: Fake, sent: Sent, signIn: FakeSignIn): Reply => {
  const query = sent.query ?? {};
  const assigned = signIn.accounts ?? fake.accounts;
  if (sent.path === "/assignment/accounts") {
    const start = Number(query.next_token ?? "0");
    const page = assigned.slice(start, start + fake.pageSize);
    const next =
      start + fake.pageSize < assigned.length
        ? String(start + fake.pageSize)
        : undefined;
    const listed = {
      accountList: page.map((each) => ({
        accountId: each.id,
        accountName: each.name,
        emailAddress: "root@example.com",
      })),
    };
    return json(next === undefined ? listed : { ...listed, nextToken: next });
  }
  if (sent.path === "/assignment/roles") {
    const account = assigned.find((each) => each.id === query.account_id);
    if (account === undefined) {
      return json({ message: "No access" }, 403);
    }
    return json({
      roleList: account.roles.map((roleName) => ({
        accountId: account.id,
        roleName,
      })),
    });
  }
  return json({ message: "not found" }, 404);
};

const Rpc = Schema.Struct({
  id: Schema.optionalKey(Schema.Int),
  method: Schema.String,
  params: Schema.optionalKey(
    Schema.Struct({
      arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
      name: Schema.optionalKey(Schema.String),
      _meta: Schema.optionalKey(Schema.Struct({ AWS_REGION: Schema.String })),
    })
  ),
});

/** The JSON-RPC message a request to the MCP server carried. */
export const rpc = (sent: Sent) => Schema.decodeUnknownSync(Rpc)(sent.body);

/** AWS's managed MCP server: initialize, the initialized notice, tools/call. */
const mcp = (fake: Fake, sent: Sent): Reply => {
  const message = rpc(sent);
  if (message.method === "initialize") {
    return json(
      {
        id: message.id ?? null,
        jsonrpc: "2.0",
        result: {
          capabilities: { tools: {} },
          protocolVersion: "2025-06-18",
          serverInfo: { name: "fake" },
        },
      },
      200,
      { "mcp-session-id": SESSION }
    );
  }
  if (sent.headers?.["mcp-session-id"] !== SESSION) {
    return json({ message: "no session" }, 400);
  }
  if (message.method === "notifications/initialized") {
    return { ...json(null, 202), body: null };
  }
  if (message.method === "tools/list") {
    const listed = fake.listRefused
      ? {
          error: {
            code: -32_603,
            message: "AccessDenied: the role may not use this server",
          },
        }
      : {
          result: { tools: Object.keys(fake.tools).map((name) => ({ name })) },
        };
    return json({ id: message.id ?? null, jsonrpc: "2.0", ...listed });
  }
  if (fake.toolCallStatus !== undefined) {
    return json({ message: "The front end gave up" }, fake.toolCallStatus);
  }
  const tool = fake.tools[message.params?.name ?? ""];
  const answer =
    tool === undefined
      ? { error: { code: -32_602, message: "Unknown tool" } }
      : tool(message.params?.arguments ?? {});
  const reply = { id: message.id ?? null, jsonrpc: "2.0", ...answer };
  return fake.stream
    ? {
        ...json(`event: message\ndata: ${JSON.stringify(reply)}\n\n`),
        content_type: "text/event-stream",
      }
    : json(reply);
};

export const standIn = (
  setup: Partial<Fake> = {},
  options: {
    readonly worker?: string;
    readonly gate?: boolean;
    readonly caller?: string;
    readonly missingDevice?: boolean;
    /** Do what the worker does when it starts, beside each run, on a test clock. */
    readonly starts?: boolean;
  } = {}
) => {
  const fake: Fake = {
    accounts: [
      { id: "123456789012", name: "Sandbox", roles: ["ReadOnly", "Admin"] },
      { id: "111122223333", name: "shop-prod", roles: ["ReadOnly"] },
    ],
    pageSize: 100,
    stream: false,
    tools: {
      aws___get_tasks: () => ({
        result: { content: [{ text: "tasks", type: "text" }] },
      }),
      aws___run_script: () => ({
        result: { content: [{ text: "ran", type: "text" }] },
      }),
    },
    unknown: false,
    listRefused: false,
    raiseFails: 0,
    signIns: [
      {
        connectedAt: "2026-01-01T00:00:00.000Z",
        id: WORK_ID,
        name: "work",
      },
    ],
    stateFails: () => false,
    lookups: 0,
    whenAsked: undefined,
    unavailableAt: undefined,
    unavailableReason: "aws did not answer in time",
    unavailableSaid: "api.not-answered",
    isUnsent: false,
    signInAgain: undefined,
    needsSignIn: false,
    toolCallFails: undefined,
    toolCallStatus: undefined,
    ...setup,
  };
  const sent: Sent[] = [];
  const held = (
    service: string,
    account: string | undefined
  ): Effect.Effect<FakeSignIn, AccountNotFound> => {
    const found = fake.signIns.find(
      (each) => account === undefined || each.name === account
    );
    if (found !== undefined) {
      return Effect.succeed(found);
    }
    const missing = {
      available: fake.signIns.map((each) => each.name),
      service,
      sign_in_url: "http://127.0.0.1:3111/connect/start?service=aws",
    };
    return Effect.fail(
      new AccountNotFound(
        account === undefined ? missing : { ...missing, account }
      )
    );
  };
  const shown = (signIn: FakeSignIn) => ({
    account: signIn.name,
    connected_at: signIn.connectedAt,
    default: signIn === fake.signIns[0],
    identity: { id: "1", name: "someone" },
    labels: [],
    scopes: [],
    service: "aws",
    services: ["aws"],
    sign_in_url: "http://127.0.0.1:3111/connect/start?service=aws",
    status: fake.needsSignIn
      ? ("needs_sign_in" as const)
      : ("connected" as const),
  });
  const devices: (
    | typeof deviceStart.input.Type
    | typeof deviceState.input.Type
  )[] = [];
  const connect = serve(
    implement(deviceStart, (input) =>
      Effect.gen(function* start() {
        devices.push(input);
        if (fake.unknown) {
          return yield* new UnknownService({
            known: [],
            service: input.service,
          });
        }
        if (fake.unavailableAt === "start") {
          return yield* new SignInFailed({
            kind: "site",
            reason: fake.unavailableReason,
          });
        }
        return {
          account: input.account ?? "main",
          attempt: "example-attempt",
          code: "WXYZ-1234",
          expires_at: "2030-01-01T00:00:00.000Z",
          link: "https://example.awsapps.com/start/#/device?user_code=WXYZ-1234",
        };
      })
    ),
    implement(deviceState, (input) => {
      devices.push(input);
      return Effect.succeed({ account: "work", state: "connected" as const });
    }),
    implement(request, (input) =>
      Effect.gen(function* answering() {
        sent.push(input);
        fake.whenAsked?.(input);
        if (fake.unknown) {
          return yield* new UnknownService({ known: [], service: "aws" });
        }
        if (fake.signInAgain !== undefined) {
          return yield* new SignInRequired({
            account: "work",
            reason: fake.signInAgain,
            service: "aws",
            sign_in_url: "http://127.0.0.1:3111/connect/start?service=aws",
          });
        }
        if (
          input.sign !== undefined &&
          rpc(input).method === fake.unavailableAt
        ) {
          return yield* new ServiceUnavailable({
            ...(fake.isUnsent && { not_sent: true }),
            reason: fake.unavailableReason,
            said: { args: {}, id: fake.unavailableSaid },
            service: "aws",
          });
        }
        const signIn = yield* held("aws", input.account);
        return input.sign === undefined
          ? portal(fake, input, signIn)
          : mcp(fake, input);
      })
    ),
    implement(connectSignIn, (input) =>
      fake.unknown
        ? Effect.fail(new UnknownService({ known: [], service: "aws" }))
        : Effect.succeed({
            account: input.account ?? "work",
            service: "aws",
            attempt: "example-attempt",
            url: "http://127.0.0.1:3111/connect/start?service=aws",
          })
    ),
    implement(getAccount, (input) => {
      fake.lookups += 1;
      return held(input.service, input.account).pipe(
        Effect.map((signIn) =>
          signIn.id === undefined
            ? shown(signIn)
            : { ...shown(signIn), account_id: signIn.id }
        )
      );
    }),
    // As connect lists them: without the accounts' own ids.
    implement(listConnected, () =>
      Effect.succeed({
        accounts: fake.signIns.map((signIn) => ({
          ...shown(signIn),
          display_name: signIn.name,
          named: false,
        })),
      })
    )
  );
  const state = memoryState();
  // approval-gate with receipts, standing in as person-approval ships it.
  const gate = new GateStandIn();
  const raised: unknown[] = [];
  const worker = Layer.mergeAll(
    functions,
    checkJob.layer.pipe(Layer.provide(checkerLive)),
    options.starts === true ? takenOverAtStart : Layer.empty
  ).pipe(
    Layer.provide(
      settings.of({
        check_every_hours: 6,
        production_words: ["prod", "production"],
        tool_call_minutes: 1,
      })
    ),
    Layer.provide(keyValueStore({ scope: SCOPE }))
  );
  const intercept = (
    made: { readonly functionId: string; readonly payload: unknown },
    proceed: Effect.Effect<unknown, CallFailed>
  ): Effect.Effect<unknown, CallFailed> => {
    const { functionId, payload } = made;
    if (
      functionId.startsWith("state::") &&
      Predicate.hasProperty(payload, "key") &&
      fake.stateFails(functionId, String(payload.key))
    ) {
      return Effect.fail(
        new CallFailed({
          code: "TIMEOUT",
          functionId,
          message: "the state worker is away",
        })
      );
    }
    if (
      options.missingDevice === true &&
      (functionId === deviceStart.id || functionId === deviceState.id)
    ) {
      return Effect.fail(
        new CallFailed({
          code: "function_not_found",
          functionId,
          message: "no such function",
        })
      );
    }
    if (functionId === onAccountsChanged.id) {
      if (fake.raiseFails > 0) {
        fake.raiseFails -= 1;
        return Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId,
            message: "the engine did not deliver it",
          })
        );
      }
      raised.push(payload);
    }
    // The engine failing the tools/call request with a code of its own, as connect cannot.
    if (
      fake.toolCallFails !== undefined &&
      functionId === request.id &&
      Predicate.hasProperty(payload, "body") &&
      Predicate.hasProperty(payload.body, "method") &&
      payload.body.method === "tools/call"
    ) {
      return Effect.fail(
        new CallFailed({
          code: fake.toolCallFails,
          functionId: request.id,
          message: "the engine says so",
        })
      );
    }
    return proceed;
  };
  const served =
    options.gate === false
      ? Layer.mergeAll(worker, connect)
      : Layer.mergeAll(worker, connect, serve(gate.consume));
  const engine = { intercept, name: options.worker ?? "harness", state };
  const layer = served.pipe(
    Layer.provideMerge(
      testLayer(
        options.caller === undefined
          ? engine
          : { ...engine, caller: { worker: options.caller } }
      )
    )
  );
  return {
    fake,
    devices,
    /** A person allows a held call in approval-gate: `allow(args, functionId, session?)`. */
    allow: allowIn(gate),
    /** approval-gate with receipts, standing in. */
    gate,
    /** The aws::on-accounts-changed events raised. */
    raised,
    /** Run an effect, usually a `call` of one of the functions, and get its result. */
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(
          Effect.provide(
            options.starts === true
              ? layer.pipe(Layer.provideMerge(TestClock.layer()))
              : layer
          )
        )
      ),
    sent,
    /** iii's state worker as the functions see it. */
    state,
  };
};
