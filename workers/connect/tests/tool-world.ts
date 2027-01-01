// connect::call-tool as it is registered, against a stand-in of a service's MCP server: nothing of
// connect is replaced but the seam no account has yet, the sign-in for tools.
import { Effect, Layer, Option, Redacted } from "effect";
import type { Tracer } from "effect";
import { FetchHttpClient } from "effect/http";
import type { WideEvent } from "evlog";
import { call, implement, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";
import { stateSet } from "iii-effect/state";

import type { AccountRecord } from "../src/accounts.ts";
import { keyOf, PublicUrl } from "../src/accounts.ts";
import { DeviceGrants } from "../src/amazon-identity.ts";
import { workersList } from "../src/callees.ts";
import { CallingWorker } from "../src/calling-worker.ts";
import type { Calling } from "../src/calling-worker.ts";
import { callTool } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { Operator, operatorFromEnv } from "../src/operator.ts";
import { knowService, nameOf, say } from "../src/said.ts";
import { defaults, settings } from "../src/settings.ts";
import type { PublishedTools } from "../src/testing/tool-schemas.ts";
import { toolServer } from "../src/testing/tool-server.ts";
import type { ToolServerOptions } from "../src/testing/tool-server.ts";
import { callToolLive } from "../src/tool-call.ts";
import { toolCountsLive } from "../src/tool-counts.ts";
import { questionsLive } from "../src/tool-questions.ts";
import {
  noToolSignIns,
  ToolSignIns,
  toolSignInRequired,
} from "../src/tool-sign-in.ts";
import type { ToolSignIn } from "../src/tool-sign-in.ts";
import { makeWaiting, ToolWaiting } from "../src/tool-waiting.ts";

export const TOOLS_URL = "https://tools.example.com/mcp/v1";
export const DECLINED = "Canceled. The person said no.";
export const BLOCKED = "Your administrator blocks this.";

/** A service of nobody's, with a tool of each kind. */
export const notes: Service = {
  api: {
    base_url: "https://notes.example.com",
    tools: {
      day: {
        counts: { search: 10 },
        most: 40,
        time_zone: "America/Los_Angeles",
      },
      errors: {
        administrator: { codes: ["AdminBlocks"], texts: [BLOCKED] },
        at: ["/_meta/example.com~1error/reason"],
        codes: ["PersonDeclined", "AdminBlocks", "QuotaSpent", "NOT_FOUND"],
        limit: { codes: ["QuotaSpent"] },
        person: { codes: ["PersonDeclined"], texts: [DECLINED] },
        status_at: "/_meta/example.com~1error/code",
      },
      names: ["search", "send"],
      questions: { allows: ["yes"], refuses: ["no"] },
      url: TOOLS_URL,
    },
  },
  auth: {
    authorization_endpoint: "https://notes.example.com/authorize",
    client: { type: "operator" },
    issuer: "https://notes.example.com",
    scopes: ["notes"],
    token_endpoint: "https://notes.example.com/token",
    type: "oauth2",
  },
  errors: { at: "/error/status", codes: ["PERMISSION_DENIED", "NOT_FOUND"] },
  id: "notes",
  identity: { id: "id", path: "/me" },
  name: "Notes",
};

export const published: PublishedTools = {
  tools: {
    search: {
      input: {
        properties: {
          query: { type: "string" },
          view: { enum: ["FULL", "SHORT"], type: "string" },
        },
        required: ["query"],
        type: "object",
      },
      output: {
        properties: { found: { items: { type: "string" }, type: "array" } },
        type: "object",
      },
    },
    send: {
      input: {
        properties: { id: { type: "string" } },
        required: ["id"],
        type: "object",
      },
      output: { properties: { id: { type: "string" } }, type: "object" },
    },
  },
  url: TOOLS_URL,
};

export const ACCOUNT = "private-account-label";
const PERSON = "someone-private@example.com";
export const FIRST = "first-token-long-enough-to-blank";
export const SECOND = "second-token-long-enough-to-blank";

const record: AccountRecord = {
  account: ACCOUNT,
  account_id: "00000000-0000-4000-8000-000000000001",
  connected_at: "2026-12-01T00:00:00.000Z",
  identity: { id: "1", name: PERSON },
  scopes: ["notes"],
  service: "notes",
  on: { notes: "https://notes.example.com" },
  status: "connected",
};
/** What no log, span or event may hold. */
export const PRIVATE = [ACCOUNT, PERSON, FIRST, SECOND];

/** The stored account changes under a call that is on its way, as another call of connect's would. */
export const changeAccount = (
  state: MemoryState,
  changed: Partial<AccountRecord>
) => {
  state(stateSet.id, {
    key: keyOf("notes", ACCOUNT),
    scope: "connect.accounts",
    value: { ...record, ...changed },
  });
};

export interface WorldOptions extends Partial<ToolServerOptions> {
  /** What the stored account has turned on. */
  readonly on?: Readonly<Record<string, string>>;
  readonly calling?: Calling;
  /** What the look for who calls waits for first, the first thing a call asks; nothing unless given. */
  readonly lookingUp?: Effect.Effect<void>;
  readonly fetch?: typeof globalThis.fetch;
  /** Functions served beside connect::call-tool, such as one that calls it or stands for a gate. */
  readonly functions?: Layer.Layer<never, never, IIIWorker>;
  readonly megabytes?: number;
  /** What a renewal answers, in place of the same sign-in with a new token. */
  readonly renewed?: ToolSignIn;
  /** Runs before a renewal answers; it answers at once unless given. */
  readonly renewing?: Effect.Effect<void>;
  readonly senders?: Readonly<Record<string, readonly string[]>>;
  readonly service?: Service;
  /** The account's sign-in for tools: one made for notes at its address unless given. */
  readonly signIn?: ToolSignIn;
  readonly signInNow?: () => ToolSignIn;
  readonly signIns?: "none";
  readonly state?: MemoryState;
  /** Whether whoever runs the engine said that a gate here can ask a service's question. */
  readonly questions?: boolean;
  readonly tracer?: Tracer.Tracer;
  /** What connect remembers of open questions: a memory of this world's own unless given. */
  readonly waiting?: ReturnType<typeof makeWaiting>;
}

/** A sign-in for the tools of notes at their address, whatever the description says since. */
export const signInOf = (
  token: string,
  changed: Partial<ToolSignIn> = {}
): ToolSignIn => ({
  id: "one",
  madeFor: { service: "notes", url: TOOLS_URL },
  token: Redacted.make(token),
  ...changed,
});

const signedIn = (
  current: () => ToolSignIn,
  renewed: Effect.Effect<ToolSignIn>,
  ended: string[]
) =>
  Layer.succeed(ToolSignIns, {
    current: () => Effect.sync(current),
    ended: (service, account, { token }) => {
      ended.push(Redacted.value(token));
      return toolSignInRequired(
        account,
        say("tools.sign-in-ended", { service: nameOf(service) })
      );
    },
    renewed: () => renewed,
  });

export const world = (options: WorldOptions = {}) => {
  const service = options.service ?? notes;
  knowService(service);
  const server = toolServer({
    answer: options.answer ?? (() => ({ _tag: "silent" })),
    published: options.published ?? published,
    unlisted: options.unlisted ?? [],
    withdrawn: options.withdrawn ?? [],
  });
  const state = options.state ?? memoryState();
  state(stateSet.id, {
    key: service.id,
    scope: "connect.services",
    value: service,
  });
  state(stateSet.id, {
    key: keyOf("notes", ACCOUNT),
    scope: "connect.accounts",
    value: { ...record, on: options.on ?? record.on },
  });
  const events: WideEvent[] = [];
  const ended: string[] = [];
  /** One entry for each renewal asked for. */
  const renewals: string[] = [];
  const renewed = Effect.suspend(() => {
    renewals.push("asked");
    return (options.renewing ?? Effect.void).pipe(
      Effect.as(options.renewed ?? signInOf(SECOND))
    );
  });
  const seams = Layer.mergeAll(
    options.signIns === "none"
      ? noToolSignIns
      : signedIn(
          options.signInNow ?? (() => options.signIn ?? signInOf(FIRST)),
          renewed,
          ended
        ),
    Layer.succeed(CallingWorker, {
      now: (options.lookingUp ?? Effect.void).pipe(
        Effect.as(
          options.calling ?? ({ _tag: "worker", name: "notes" } as const)
        )
      ),
    }),
    Layer.succeed(PublicUrl, {
      get: Effect.succeed("https://iii.example.com"),
      tailnet: Effect.succeed("https://iii.example.com"),
    }),
    Layer.succeed(Operator, {
      ...operatorFromEnv(
        options.questions === true ? { CONNECT_TOOL_QUESTIONS: "1" } : {}
      ),
      senders: options.senders ?? {},
    }),
    Layer.succeed(DeviceGrants, {
      durable: () => Effect.succeed(Option.none()),
    }),
    settings.of({
      ...defaults,
      most_answer_megabytes: options.megabytes ?? 1,
    }),
    FetchHttpClient.layer.pipe(
      Layer.provide(
        Layer.succeed(FetchHttpClient.Fetch, options.fetch ?? server.fetch)
      )
    )
  );
  const layer = serve(
    callToolLive,
    implement(workersList, () => Effect.succeed({ workers: [] }))
  ).pipe(
    Layer.merge(options.functions ?? Layer.empty),
    Layer.provide(toolCountsLive),
    Layer.provide(questionsLive),
    Layer.provide(seams),
    Layer.provide(Layer.succeed(ToolWaiting, options.waiting ?? makeWaiting())),
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
        state,
      })
    )
  );
  const ask = (tool: string, given: typeof callTool.input.Type.arguments) =>
    call(callTool, {
      account: ACCOUNT,
      arguments: given,
      service: service.id,
      tool,
    });
  const provided = <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof layer>>
  ) => {
    const run = effect.pipe(Effect.provide(layer));
    return options.tracer === undefined
      ? run
      : run.pipe(Effect.withTracer(options.tracer));
  };
  return { ask, ended, events, layer, provided, renewals, server, state };
};
