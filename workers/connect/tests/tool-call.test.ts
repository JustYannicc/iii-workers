// connect::call-tool: who may ask, where the sign-in goes, and for each way a call can end whether
// its failure says the truth about what was done.
import "iii-effect/private";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Duration, Effect, Exit, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  asUnit,
  call,
  CallerWait,
  defineFunction,
  memoryState,
  waitFor,
} from "iii-effect";
import type { MemoryState } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { callTool } from "../src/contracts.ts";
import { ServiceRefused, ServiceUnavailable } from "../src/service-contract.ts";
import { whyNot } from "../src/services.ts";
import { toolReply } from "../src/testing/tool-server.ts";
import type { ToolReply } from "../src/testing/tool-server.ts";
import { CALL_DEADLINE } from "../src/tool-call.ts";
import { asRun, defineTools, KIT_WAITS } from "../src/tool-kit.ts";
import { whyNotTools } from "../src/tool-rules.ts";
import { PLEX, recordingTracer } from "./listed-world.ts";
import {
  ACCOUNT,
  BLOCKED,
  changeAccount,
  DECLINED,
  FIRST,
  notes,
  PRIVATE,
  SECOND,
  signInOf,
  TOOLS_URL,
  world,
} from "./tool-world.ts";
import type { WorldOptions } from "./tool-world.ts";

const SECRET_WORDS = "words only the person and the service may read";
const SENT = { id: SECRET_WORDS };

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), String(exit));
  const found = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(found?._tag === "Fail", String(exit));
  return found.error;
};

/** What a failure says, as it goes over the bus. */
const Said = Schema.Struct({
  _tag: Schema.String,
  by: Schema.optional(Schema.String),
  code: Schema.optional(Schema.String),
  may_have_run: Schema.optional(Schema.Boolean),
  status: Schema.optional(Schema.Int),
});
const decodeSaid = Schema.decodeUnknownSync(Schema.fromJsonString(Said));
const saidOf = (failure: Error) => {
  const { may_have_run: maybe = false, ...is } = decodeSaid(
    JSON.stringify(failure)
  );
  return { is, maybe };
};

/** One `send` against a server that answers so, and what came of it. */
const sending = async (options: WorldOptions) => {
  const made = world(options);
  const exit = await Effect.runPromiseExit(
    made.provided(made.ask("send", SENT))
  );
  return { ...made, exit };
};

const meta = (fields: Record<string, string | number>) => ({
  "example.com/error": fields,
});

interface Row {
  readonly name: string;
  readonly reply: ToolReply;
  readonly is: Omit<typeof Said.Type, "may_have_run">;
  /** Whether it says that it may have been done. */
  readonly maybe: boolean;
  /** The server's list lacks the tool, though it answers the call. */
  readonly unlisted?: true;
  readonly withdrawn?: readonly string[];
}

const refusedBy = (by: string) => ({ _tag: "ToolRefused", by });
const failed = (status: number, code = "other") => ({
  _tag: "ServiceRefused",
  code,
  status,
});
const UNCLEAR = { _tag: "ServiceUnavailable" };

const ROWS: readonly Row[] = [
  {
    is: refusedBy("question"),
    maybe: false,
    name: "a question, refused as connect declares no form",
    reply: toolReply.asks,
  },
  {
    is: refusedBy("question"),
    maybe: false,
    name: "a question asked all the same",
    reply: toolReply.result({
      inputRequests: { choice: { method: "elicitation/create" } },
      requestState: "opaque",
      resultType: "input_required",
    }),
  },
  {
    is: refusedBy("person"),
    maybe: false,
    name: "the person said no, by code",
    reply: toolReply.fails("anything", meta({ reason: "PersonDeclined" })),
  },
  {
    is: refusedBy("person"),
    maybe: false,
    name: "the person said no, by its sentence alone",
    reply: toolReply.fails(DECLINED),
  },
  {
    is: refusedBy("administrator"),
    maybe: false,
    name: "an administrator blocks it, by code though the sentence says otherwise",
    reply: toolReply.fails(DECLINED, meta({ reason: "AdminBlocks" })),
  },
  {
    is: refusedBy("administrator"),
    maybe: false,
    name: "an administrator blocks it, by its sentence alone",
    reply: toolReply.fails(BLOCKED),
  },
  {
    is: refusedBy("gone"),
    maybe: false,
    name: "the tool is no longer listed",
    reply: toolReply.asks,
    withdrawn: ["send"],
  },
  {
    is: failed(400),
    maybe: false,
    name: "arguments refused, the tool still listed",
    reply: toolReply.rpcError(-32_602, 400),
  },
  {
    is: { ...refusedBy("limit") },
    maybe: true,
    name: "HTTP 429, which does not prove that nothing was done",
    reply: toolReply.http(429, {}, { "retry-after": "60" }),
  },
  {
    is: refusedBy("limit"),
    maybe: true,
    name: "a spent quota, by code",
    reply: toolReply.fails("anything", meta({ reason: "QuotaSpent" })),
  },
  {
    is: failed(404, "NOT_FOUND"),
    maybe: false,
    name: "a refusal with its status and a declared code",
    reply: toolReply.fails(
      SECRET_WORDS,
      meta({ code: 404, reason: "NOT_FOUND" })
    ),
  },
  {
    is: failed(400),
    maybe: true,
    name: "a refusal nobody can classify",
    reply: toolReply.fails(SECRET_WORDS),
  },
  {
    is: failed(503),
    maybe: true,
    name: "a failure of the tool's own that is a fault",
    reply: toolReply.fails(SECRET_WORDS, meta({ code: 503 })),
  },
  {
    is: failed(403, "PERMISSION_DENIED"),
    maybe: false,
    name: "HTTP 403 with the API's own error",
    reply: toolReply.http(403, {
      error: { code: 403, status: "PERMISSION_DENIED" },
    }),
  },
  {
    is: failed(403),
    maybe: false,
    name: "HTTP 403 whose body is the list of tools is no answer",
    reply: toolReply.http(403, {
      id: 1,
      jsonrpc: "2.0",
      result: { tools: [{ name: "send" }] },
    }),
  },
  {
    is: failed(302),
    maybe: true,
    name: "a redirect elsewhere",
    reply: toolReply.http(302, {}, { location: "https://other.example.com/" }),
  },
  {
    is: failed(307),
    maybe: true,
    name: "a redirect within the service",
    reply: toolReply.http(307, {}, { location: "/mcp/v2" }),
  },
  {
    is: failed(500),
    maybe: true,
    name: "a JSON-RPC error that says the tool broke",
    reply: toolReply.rpcError(-32_603),
  },
  {
    is: failed(400),
    maybe: true,
    name: "a JSON-RPC error that says the tool broke, with a refusal's status",
    reply: toolReply.rpcError(-32_603, 400),
  },
  {
    is: UNCLEAR,
    maybe: true,
    name: "a result and an error in one answer",
    reply: toolReply.http(200, {
      error: { code: -32_602, message: "server words" },
      id: 1,
      jsonrpc: "2.0",
      result: { content: [], structuredContent: { id: "m1" } },
    }),
  },
  {
    is: UNCLEAR,
    maybe: false,
    name: "HTTP 404 while the tool is still listed: nobody there read the call",
    reply: toolReply.http(404),
  },
  {
    is: UNCLEAR,
    maybe: false,
    name: "HTTP 404 with the API's own error, which is no tool's not found",
    reply: toolReply.http(404, { error: { code: 404, status: "NOT_FOUND" } }),
  },
  {
    is: UNCLEAR,
    maybe: false,
    name: "a method the server does not know, with HTTP 404",
    reply: toolReply.rpcError(-32_601, 404),
  },
  {
    is: UNCLEAR,
    maybe: false,
    name: "a method the server does not know, with HTTP 200",
    reply: toolReply.rpcError(-32_601, 200),
  },
  {
    is: UNCLEAR,
    maybe: true,
    name: "HTTP 404 with an error that says it broke, though the tool is no longer listed",
    reply: toolReply.rpcError(-32_603, 404),
    unlisted: true,
  },
  {
    is: refusedBy("gone"),
    maybe: false,
    name: "HTTP 404 for a tool that is no longer listed",
    reply: toolReply.http(404),
    unlisted: true,
  },
  {
    is: failed(400),
    maybe: true,
    name: "HTTP 400 with a JSON-RPC code nobody declared",
    reply: toolReply.rpcError(-32_050, 400),
  },
  {
    is: failed(400),
    maybe: true,
    name: "HTTP 400 with an error that says it broke, without saying that it is JSON-RPC",
    reply: toolReply.http(400, {
      error: { code: -32_603, message: "server words" },
    }),
  },
  {
    is: failed(401),
    maybe: true,
    name: "HTTP 401 with an error that says it broke, which is not sent again",
    reply: toolReply.rpcError(-32_603, 401),
  },
  {
    is: UNCLEAR,
    maybe: true,
    name: "HTTP 503",
    reply: toolReply.http(503),
  },
  {
    is: UNCLEAR,
    maybe: true,
    name: "a success without a readable answer",
    reply: toolReply.http(200, ["neither", "one"]),
  },
  {
    is: UNCLEAR,
    maybe: true,
    name: "a kind of result this protocol does not have",
    reply: toolReply.result({ content: [], resultType: "task" }),
  },
  {
    is: UNCLEAR,
    maybe: true,
    name: "isError that is neither true nor false",
    reply: toolReply.result({ content: [], isError: "true" }),
  },
  {
    is: UNCLEAR,
    maybe: true,
    name: "a refusing status beside a tool's result",
    reply: toolReply.http(400, {
      id: 1,
      jsonrpc: "2.0",
      result: { content: [] },
    }),
  },
  {
    is: UNCLEAR,
    maybe: true,
    name: "the connection broke after it went out",
    reply: toolReply.breaks,
  },
  {
    is: { _tag: "AnswerTooLarge" },
    maybe: true,
    name: "an answer larger than connect hands on",
    reply: toolReply.answers({ id: "x".repeat(1_100_000) }),
  },
];

test.each(ROWS)("$name", async ({ is, maybe, reply, unlisted, withdrawn }) => {
  const { exit, server } = await sending({
    answer: () => reply,
    unlisted: unlisted === true ? ["send"] : [],
    withdrawn: withdrawn ?? [],
  });
  const failure = failureOf(exit);
  const said = saidOf(failure);
  assert.deepEqual(said.is, is);
  assert.equal(said.maybe, maybe);
  assert.match(
    failure.message,
    maybe ? /may have (?:been done|taken effect)/u : /./u
  );
  if (failure._tag === "ToolRefused" && !maybe) {
    assert.match(failure.message, /This was not done/u);
  }
  // Never sent again, and never a word of the service's or the person's.
  assert.equal(server.seen.length, 1);
  assert.deepEqual(server.faults, []);
  for (const words of [
    SECRET_WORDS,
    DECLINED,
    BLOCKED,
    "server words",
    FIRST,
  ]) {
    assert.ok(!JSON.stringify(failure).includes(words), words);
    assert.ok(!failure.message.includes(words), words);
  }
});

test("over real sockets no redirect is followed, neither away nor within the service", async () => {
  const asked: string[] = [];
  let location = "";
  const server = createServer((request, response) => {
    asked.push(`${request.url} ${request.headers.authorization}`);
    response.writeHead(307, { location }).end();
  });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server, "listening");
  const address = server.address();
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(address);
  const at = `http://127.0.0.1:${port}`;
  const { tools } = notes.api;
  assert.ok(tools !== undefined);
  const service = {
    ...notes,
    api: { ...notes.api, tools: { ...tools, url: `${at}/mcp/v1` } },
  };
  const redirectedTo = async (to: string) => {
    location = to;
    const { exit } = await sending({
      fetch: globalThis.fetch,
      service,
      signIn: signInOf(FIRST, {
        madeFor: { service: "notes", url: `${at}/mcp/v1` },
      }),
    });
    assert.deepEqual(saidOf(failureOf(exit)), {
      is: { _tag: "ServiceRefused", code: "other", status: 307 },
      maybe: true,
    });
  };
  await redirectedTo("/mcp/v2");
  await redirectedTo(`http://localhost:${port}/elsewhere`);
  const going = `/mcp/v1 Bearer ${FIRST}`;
  assert.deepEqual(asked, [going, going]);
});

test("a limit says when it renews, as the service's Retry-After has it", async () => {
  const { exit } = await sending({
    answer: () => toolReply.http(429, {}, { "retry-after": "60" }),
  });
  const failure = failureOf(exit);
  assert.ok(failure._tag === "ToolRefused");
  const wait = Date.parse(failure.renews_at ?? "") - Date.now();
  assert.ok(wait > 0 && wait <= 60_000, String(wait));
});

test.each([
  { from: "JSON", reply: toolReply.answers({ id: "m1" }) },
  { from: "a stream", reply: toolReply.answers({ id: "m1" }, "closed") },
  {
    from: "a stream left open",
    reply: toolReply.answers({ id: "m1" }, "open"),
  },
])("an answer comes back as data and content from $from", async ({ reply }) => {
  const { exit, server } = await sending({ answer: () => reply });
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    content: [{ text: '{"id":"m1"}', type: "text" }],
    structured: { id: "m1" },
  });
  assert.deepEqual(server.faults, []);
});

test("a token the service writes back is blanked", async () => {
  const { exit } = await sending({
    answer: () => toolReply.answers({ id: `it was ${FIRST}` }),
  });
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(!JSON.stringify(exit.value).includes(FIRST));
});

test("a 401 renews the sign-in once and sends the very same call again", async () => {
  const { exit, server } = await sending({
    answer: ({ authorization }) =>
      authorization === `Bearer ${FIRST}`
        ? toolReply.http(401)
        : toolReply.answers({ id: "m1" }),
  });
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [first, second, ...more] = server.seen;
  assert.deepEqual(more, []);
  assert.equal(first?.raw, second?.raw);
  assert.equal(second?.authorization, `Bearer ${SECOND}`);
});

test("a second 401 ends the sign-in for tools, and nothing was done", async () => {
  const { ended, exit, server } = await sending({
    answer: () => toolReply.http(401),
  });
  assert.equal(failureOf(exit)._tag, "SignInRequired");
  assert.equal(server.seen.length, 2);
  assert.deepEqual(ended, [SECOND]);
});

const answered = () => toolReply.answers({ id: "m1" });

const API = "https://notes.example.com";
const movedTools = (url: string) => {
  const { tools } = notes.api;
  assert.ok(tools !== undefined);
  return { ...notes, api: { ...notes.api, tools: { ...tools, url } } };
};

test.each([
  { on: {}, reason: /not turned on/u, what: "the service is switched off" },
  {
    on: { notes: "https://before.example.com" },
    reason: /moved to another address/u,
    what: "base_url moved",
  },
  {
    on: { notes: API },
    reason: /moved to another address/u,
    service: movedTools("https://elsewhere.example.com/mcp/v1"),
    what: "tools.url moved",
  },
  {
    on: { notes: API },
    reason: /moved to another address/u,
    // The person agreed to one address, not to everything at its host.
    service: movedTools("https://tools.example.com/mcp/v2"),
    what: "tools.url moved within its host",
  },
])("nothing is sent once $what", async ({ on, reason, service }) => {
  const asked: string[] = [];
  const { exit } = await sending({
    fetch: async (input) => {
      await Promise.resolve();
      asked.push(new Request(input).url);
      return Response.json({});
    },
    on,
    service: service ?? notes,
  });
  const failure = failureOf(exit);
  assert.ok(failure._tag === "SignInRequired");
  assert.match(failure.reason, reason);
  assert.deepEqual(asked, []);
});

test.each([
  {
    madeFor: { service: "notes", url: "https://elsewhere.example.com/mcp/v1" },
    what: "another address",
  },
  {
    madeFor: { service: "other", url: TOOLS_URL },
    what: "another service",
  },
])("a renewed sign-in made for $what is not sent", async ({ madeFor }) => {
  const { exit, server } = await sending({
    answer: () => toolReply.http(401),
    renewed: signInOf(SECOND, { madeFor }),
  });
  assert.equal(failureOf(exit)._tag, "SignInRequired");
  assert.equal(server.seen.length, 1);
});

test.each([
  { changed: { on: {} }, what: "its service is switched off" },
  {
    changed: { account_id: "00000000-0000-4000-8000-000000000002" },
    what: "another account took its name",
  },
])("no second call goes out once $what", async ({ changed }) => {
  const state = memoryState();
  const { exit, server } = await sending({
    answer: () => {
      changeAccount(state, changed);
      return toolReply.http(401);
    },
    state,
  });
  assert.equal(failureOf(exit)._tag, "SignInRequired");
  assert.equal(server.seen.length, 1);
});

test("a call is not sent again as another sign-in that finished meanwhile", async () => {
  const { exit, server } = await sending({
    answer: () => toolReply.http(401),
    renewed: signInOf(SECOND, { id: "two" }),
  });
  const failure = failureOf(exit);
  assert.ok(failure._tag === "ServiceUnavailable");
  assert.equal(failure.may_have_run, undefined);
  assert.equal(server.seen.length, 1);
});

test("a 401 said inside an answer is no proof, and the call is not sent again", async () => {
  const { exit, server } = await sending({
    answer: () => toolReply.fails("sign in", meta({ code: 401 })),
  });
  assert.equal(failureOf(exit)._tag, "ServiceRefused");
  assert.equal(server.seen.length, 1);
});

test("no connection made means nothing went out", async () => {
  const refused = Object.assign(new Error("connect ECONNREFUSED"), {
    code: "ECONNREFUSED",
    syscall: "connect",
  });
  const { exit } = await sending({
    fetch: async () => {
      await Promise.resolve();
      throw new TypeError("fetch failed", { cause: refused });
    },
  });
  const failure = failureOf(exit);
  assert.ok(failure._tag === "ServiceUnavailable");
  assert.equal(failure.may_have_run, undefined);
});

test("a lost answer says that the call arrived, not that nobody was reached", async () => {
  const { exit } = await sending({ answer: () => toolReply.breaks });
  assert.equal(
    failureOf(exit).message,
    "notes gave no clear answer, so it may have been done all the same: Notes got the call, and no whole answer came back. Look before trying again."
  );
});

test("one deadline holds the whole call: past it nothing is sent any more", async () => {
  const made = world({ answer: () => toolReply.silent });
  const exit = await Effect.runPromise(
    Effect.gen(function* late() {
      const asked = yield* made
        .provided(made.ask("send", SENT))
        .pipe(Effect.exit, Effect.forkChild);
      yield* waitFor("the call to arrive", () => made.server.seen.length === 1);
      yield* TestClock.adjust(CALL_DEADLINE);
      return yield* Fiber.join(asked);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  const failure = failureOf(exit);
  assert.ok(failure._tag === "ServiceUnavailable");
  assert.equal(failure.may_have_run, true);
  assert.equal(made.server.seen.length, 1);
});

test("a renewal after a 401 that comes too late leaves nothing done", async () => {
  const made = world({
    answer: () => toolReply.http(401),
    renewing: Effect.never,
  });
  const exit = await Effect.runPromise(
    Effect.gen(function* late() {
      const asked = yield* made
        .provided(made.ask("send", SENT))
        .pipe(Effect.exit, Effect.forkChild);
      yield* waitFor("the renewal to begin", () => made.renewals.length === 1);
      yield* TestClock.adjust(CALL_DEADLINE);
      return yield* Fiber.join(asked);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  const failure = failureOf(exit);
  assert.ok(failure._tag === "ServiceUnavailable");
  assert.match(failure.message, /too long, and this was not done/u);
  assert.equal(failure.may_have_run, undefined);
  assert.equal(made.server.seen.length, 1);
});

test("a call that is held up before it has its service ends in time too, with nothing done", async () => {
  let isLooking = false;
  const made = world({
    lookingUp: Effect.sync(() => {
      isLooking = true;
    }).pipe(Effect.andThen(Effect.never)),
  });
  const exit = await Effect.runPromise(
    Effect.gen(function* late() {
      const asked = yield* made
        .provided(made.ask("send", SENT))
        .pipe(Effect.exit, Effect.forkChild);
      yield* waitFor("the call to begin", () => isLooking);
      yield* TestClock.adjust(CALL_DEADLINE);
      return yield* Fiber.join(asked);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  const failure = failureOf(exit);
  assert.ok(failure._tag === "ServiceUnavailable");
  assert.match(failure.message, /too long, and this was not done/u);
  assert.equal(failure.may_have_run, undefined);
  assert.deepEqual(made.server.seen, []);
});

test("what may have been done is said in whole sentences, whatever the reason ends with", () => {
  const may = { may_have_run: true, service: "Notes" } as const;
  for (const reason of ["connect did not answer", "connect did not answer."]) {
    assert.equal(
      new ServiceUnavailable({ ...may, reason }).message,
      "Notes gave no clear answer, so it may have been done all the same: connect did not answer. Look before trying again."
    );
    const refused = { ...may, reason, status: 302 };
    assert.equal(
      new ServiceRefused(refused).message,
      "Notes answered HTTP 302: connect did not answer. It may have been done all the same: look before trying again."
    );
    assert.equal(
      new ServiceRefused({ ...refused, redirected_to: "id.example.com" })
        .message,
      "Notes answered HTTP 302: connect did not answer. It leads to id.example.com. It may have been done all the same: look before trying again."
    );
  }
});

test("the kit waits longer than the wait for the caller's name and the call together", () => {
  const longest = Duration.sum(
    Effect.runSync(CallerWait),
    Duration.fromInputUnsafe(CALL_DEADLINE)
  );
  assert.ok(
    Duration.isLessThan(longest, Duration.fromInputUnsafe(KIT_WAITS)),
    Duration.format(longest)
  );
});

test("the kit waits longer than connect takes, so connect's own word arrives", async () => {
  const tools = defineTools(notes, { search: "reads", send: "once" });
  const made = world({ answer: () => toolReply.silent });
  const exit = await Effect.runPromise(
    Effect.gen(function* late() {
      const asked = yield* made
        .provided(
          tools
            .callTool(
              "send",
              { account: ACCOUNT, arguments: SENT },
              Schema.Struct({ id: Schema.String })
            )
            .pipe(asRun, asUnit("made", {}))
        )
        .pipe(Effect.exit, Effect.forkChild);
      yield* waitFor("the call to arrive", () => made.server.seen.length === 1);
      yield* TestClock.adjust(CALL_DEADLINE);
      return yield* Fiber.join(asked);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  const failure = failureOf(exit);
  assert.ok(failure._tag === "ServiceUnavailable");
  assert.equal(failure.may_have_run, true);
  assert.equal(failure.said?.id, "tools.unclear");
  assert.match(failure.message, /it did not answer in time/u);
});

test("an account without a sign-in for tools is told so, and nothing is sent", async () => {
  const { exit, server } = await sending({ signIns: "none" });
  const failure = failureOf(exit);
  assert.ok(failure._tag === "SignInRequired");
  assert.match(failure.reason, /no sign-in for agents/u);
  assert.deepEqual(server.seen, []);
});

test("only a tool the description names is sent, and a service without tools has none", async () => {
  const made = world({ answer: () => toolReply.answers({ id: "m1" }) });
  const refusedAs = async (tool: string) => {
    const exit = await Effect.runPromiseExit(
      made.provided(made.ask(tool, SENT))
    );
    const failure = failureOf(exit);
    assert.equal(failure._tag, "ToolNotListed");
    assert.ok(!failure.message.includes(tool));
  };
  await Promise.all(["erase", "__proto__", "constructor"].map(refusedAs));
  const { tools: _, ...api } = notes.api;
  const none = await sending({ service: { ...notes, api } });
  assert.equal(failureOf(none.exit)._tag, "ToolNotListed");
  assert.deepEqual([...made.server.seen, ...none.server.seen], []);
});

const asked = async (options: WorldOptions) => {
  const { exit, server } = await sending({ answer: answered, ...options });
  return {
    sent: server.seen.length,
    tag: Exit.isSuccess(exit) ? "answered" : failureOf(exit)._tag,
  };
};

test("the same workers may ask as for connect::request, before any account is read", async () => {
  const other = { _tag: "worker", name: "other" } as const;
  assert.deepEqual(await asked({}), { sent: 1, tag: "answered" });
  assert.deepEqual(await asked({ calling: other }), {
    sent: 0,
    tag: "NotOwner",
  });
  assert.deepEqual(
    await asked({ calling: other, senders: { notes: ["other"] } }),
    { sent: 1, tag: "answered" }
  );
  assert.deepEqual(await asked({ calling: { _tag: "nobody" } }), {
    sent: 0,
    tag: "NotOwner",
  });
  assert.deepEqual(await asked({ calling: { _tag: "unknown" } }), {
    sent: 0,
    tag: "ServiceUnavailable",
  });
});

test.each([
  { from: "an answer", reply: toolReply.answers({ id: SECRET_WORDS }) },
  { from: "a refusal", reply: toolReply.fails(SECRET_WORDS) },
  {
    from: "a redirect",
    reply: toolReply.http(
      302,
      {},
      { location: `https://x.example.com/${SECRET_WORDS}` }
    ),
  },
  { from: "a 401", reply: toolReply.http(401) },
  { from: "a broken connection", reply: toolReply.breaks },
])(
  "no span, log or event holds the token, the account, an argument or a word of the service's: $from",
  async ({ reply }) => {
    const { traced, tracer } = recordingTracer();
    const { events } = await sending({ answer: () => reply, tracer });
    assert.ok(events.length > 0);
    assert.ok(traced.includes("span POST (client)"), traced.join("\n"));
    const kept = `${traced.join("\n")}\n${JSON.stringify(events)}`;
    for (const words of [...PRIVATE, SECRET_WORDS, "server words", TOOLS_URL]) {
      assert.ok(!kept.includes(words), `${words} in ${kept}`);
    }
  }
);

test("no observer sees a call, as its contract says", () => {
  assert.equal(callTool.observable, false);
});

test("the event says the tool by its declared name alone", async () => {
  const { events } = await sending({
    answer: () => toolReply.answers({ id: "m1" }),
  });
  const own = events.find((event) => event.connect !== undefined);
  assert.deepEqual(own?.connect, {
    caller: "notes",
    service: "notes",
    tool: "send",
  });
});

test("a description whose tools connect cannot hold to is not registered", () => {
  const { tools } = notes.api;
  assert.ok(tools !== undefined);
  const refused = (changed: Partial<typeof tools>, more = {}) =>
    whyNot({
      ...notes,
      api: { ...notes.api, tools: { ...tools, ...changed }, ...more },
    })?.text ?? "";
  assert.equal(whyNot(notes), undefined);
  for (const url of [
    "http://tools.example.com/mcp",
    "https://tools.example.com/mcp?key=1",
    TOOLS_URL.replace("//", "//someone@"),
    "https://tools.example.com/mcp#x",
    "not an address",
  ]) {
    assert.match(refused({ url }), /^api\.tools takes/u, url);
  }
  assert.match(refused({ names: ["send", "send"] }), /^api\.tools/u);
  assert.match(refused({ scopes: ["send", "send"] }), /^api\.tools/u);
  assert.match(refused({ day: { time_zone: "Nowhere/Else" } }), /^api\.tools/u);
  assert.match(
    refused({ day: { counts: { other: 2 }, time_zone: "UTC" } }),
    /^api\.tools/u
  );
  assert.match(
    refused({
      errors: { at: ["/x"], codes: [], person: { codes: ["Undeclared"] } },
    }),
    /^api\.tools/u
  );
  assert.match(refused({}, { withhold: ["secret"] }), /^api\.tools/u);
  assert.match(refused({}, { secret_answers: ["/keys"] }), /^api\.tools/u);
  // Judged alone: a description of listed items has rules of its own that could refuse it first.
  assert.equal(whyNotTools(notes), undefined);
  assert.match(
    whyNotTools({ ...notes, api: { ...notes.api, discovered: PLEX } })?.text ??
      "",
    /^api\.tools/u
  );
  assert.match(
    whyNot({
      ...notes,
      api: { ...notes.api, base_url: "https://{site}.example.com" },
      site: { example: "acme", kind: "label", name: "Your address" },
    })?.text ?? "",
    /^api\.tools/u
  );
});

test("a call is taken with the field the engine adds to it, which goes no further", async () => {
  const { events, provided, server } = world({
    answer: () => toolReply.answers({ id: "m1" }),
  });
  // Sent as the engine hands it over: whatever its caller gave, and the caller's own id at the top.
  const stamped = defineFunction({
    description: "connect::call-tool, given any payload.",
    error: callTool.error,
    id: callTool.id,
    input: Schema.Record(Schema.String, Schema.Json),
    output: callTool.output,
    readOnly: true,
  });
  const taken = await Effect.runPromise(
    provided(
      call(stamped, {
        _caller_worker_id: "id-of-the-calling-connection",
        account: ACCOUNT,
        arguments: { id: "d1" },
        service: "notes",
        tool: "send",
      })
    )
  );
  assert.deepEqual(taken.structured, { id: "m1" });
  assert.deepEqual(server.faults, []);
  assert.equal(server.seen.length, 1);
  assert.deepEqual(server.seen[0]?.arguments, { id: "d1" });
  assert.doesNotMatch(
    JSON.stringify([server.seen, events]),
    /id-of-the-calling-connection/u
  );
});

const Asked = Schema.Struct({
  key: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
});

test("a call that names its account reads its service once and lists no services", async () => {
  const kept = memoryState();
  const calls: string[] = [];
  const state = Object.assign((...[id, payload]: Parameters<MemoryState>) => {
    const { key = "", scope = "" } = Schema.decodeUnknownSync(Asked)(payload);
    calls.push(`${id} ${scope} ${key}`);
    return kept(id, payload);
  }, kept);
  const { ask, provided } = world({
    answer: () => toolReply.answers({ found: [] }),
    state,
  });
  calls.length = 0;
  await Effect.runPromise(provided(ask("search", { query: "x" })));
  assert.deepEqual(
    calls.filter((each) => each.includes(" connect.services ")),
    ["state::get connect.services notes"]
  );
});
