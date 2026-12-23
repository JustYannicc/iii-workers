// The page where a person makes a coding agent's key (src/agent-key-page.ts): only a person the
// operator named, on connect's tailnet address, through the http worker and from that page itself;
// the key is saved before it works, and no answer holds it; and no function makes one.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { Effect, Exit, Fiber, Layer, Option, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, CurrentInvocation, serve } from "iii-effect";
import { IIIWorker } from "iii-effect/client";
import { stateList, stateSet, stateSwap, stateTake } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import {
  agentKeyMadePageLive,
  agentKeyPageLive,
} from "../src/agent-key-page.ts";
import { agentKeyMadePage, agentKeyPage } from "../src/contracts.ts";
import {
  mcpClientsListLive,
  mcpClientsRevokeLive,
  mcpClientsShownLive,
} from "../src/mcp-clients.ts";
import { Operator } from "../src/operator.ts";
import { saveThenKeep } from "../src/save-then-keep.ts";
import { SelfFetch } from "../src/self-fetch.ts";
import { tailnetAddress } from "./declared-review-world.ts";
import { makeWorld, open } from "./harness.ts";
import type { WorldOptions } from "./harness.ts";

const ADDRESS = tailnetAddress("connect", "example");
const DOOR = "https://mcp.example.org/mcp";
const PERSON = "op@example.com";
const LOGIN = { "tailscale-user-login": PERSON };
const FROM_PAGE = {
  ...LOGIN,
  origin: ADDRESS,
  "sec-fetch-site": "same-origin",
};
const KEY = "ab".repeat(32);
const DIGEST = createHash("sha256").update(KEY, "ascii").digest("hex");

const world = (options: WorldOptions = {}) => {
  const made = makeWorld({
    allow_logins: [PERSON],
    public_address: ADDRESS,
    ...options,
  });
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

/** With the door's address set, which the shared test world leaves out. */
const withDoor = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* door() {
    const operator = yield* Operator;
    return yield* effect.pipe(
      Effect.provideService(Operator, {
        ...operator,
        mcpEndpoint: { url: DOOR },
      })
    );
  });

const bodyOf = (text: string) => ({
  text: async () => {
    await Promise.resolve();
    return text;
  },
});

const formBody = (fields: Record<string, string>) => {
  const text = new URLSearchParams(fields).toString();
  return { length: String(text.length), request_body: bodyOf(text) };
};

const LAPTOP = { key: KEY, label: "Laptop", limit: "all" };
const HOLIDAYS = "swiss-open-data::holidays::list";

const readAnswer = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      reason: Schema.optionalKey(Schema.String),
      token: Schema.optionalKey(Schema.String),
    })
  )
);

/** The token the page was given, as its form carries it. */
const tokenOf = (body: string) =>
  /name="token" value="(?<token>[^"]+)"/u.exec(body)?.groups?.token ?? "";

/** What the page's form posts, with a token `asked` was given for this answer. */
const post = (
  fields: Record<string, string> = LAPTOP,
  headers: Record<string, string> = FROM_PAGE,
  asked: Record<string, string> = LOGIN
) =>
  Effect.gen(function* answer() {
    const page = yield* agentKeyPageLive.handler({
      headers: asked,
      query_params: {},
    });
    const { length, request_body } = formBody({
      token: tokenOf(page.body),
      ...fields,
    });
    return yield* agentKeyMadePageLive.handler({
      headers: { ...headers, "content-length": length },
      method: "POST",
      query_params: {},
      request_body,
    });
  });

const kept = mcpClientsShownLive
  .handler({})
  .pipe(Effect.map(({ clients }) => clients.map(({ label }) => label)));

const NAMED = /MCP_SERVER_CLIENT_LAPTOP_[0-9A-F]{8}_TOKEN/u;
const NAME = "MCP_SERVER_CLIENT_LAPTOP_0123ABCD_TOKEN";
/** Asked by the door, the one worker the list is answered to. */
const asDoor = Effect.provideService(CurrentInvocation, {
  caller: {
    function: undefined,
    invocation: undefined,
    worker: "mcp-server",
  },
  functionId: "connect::mcp-clients::list",
  invocationId: "test",
  within: undefined,
});
const listed = mcpClientsListLive.handler({}).pipe(asDoor);

test("a person on the page adds a key: it is saved for connect alone, then works, and no answer holds it", async () => {
  const { made, run } = world();
  const exit = await run(
    withDoor(
      Effect.gen(function* add() {
        const page = yield* agentKeyPageLive.handler({
          headers: LOGIN,
          query_params: {},
        });
        const answer = yield* post();
        return { answer, clients: (yield* listed).clients, page };
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, clients, page } = exit.value;
  assert.equal(page.status_code, 200);
  assert.ok(page.body.includes(DOOR));
  assert.equal(answer.status_code, 200);
  const name = NAMED.exec(answer.body)?.[0] ?? "";
  assert.ok(!answer.body.includes(KEY));
  assert.equal(made.secrets.get(name), KEY);
  assert.deepEqual(made.readersOf.get(name) ?? [], []);
  assert.deepEqual(
    clients.map(({ digest, label }) => [digest, label]),
    [[DIGEST, "Laptop"]]
  );
});

test("a key that is not saved opens nothing, the page says so, and the person can try again on it", async () => {
  const { made, run } = world();
  const before = new Map(made.secrets);
  made.failNextWrite = true;
  const exit = await run(
    withDoor(
      Effect.gen(function* again() {
        const failed = yield* post();
        const none = yield* kept;
        const { token } = readAnswer(failed.body);
        const retried = yield* post({ ...LAPTOP, token: token ?? "" });
        return {
          failed,
          none,
          retried: retried.status_code,
          after: yield* kept,
        };
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, failed, none, retried } = exit.value;
  assert.equal(failed.status_code, 503);
  assert.match(failed.body, /could not be saved .+ opens nothing/u);
  assert.deepEqual([none, retried, after], [[], 200, ["Laptop"]]);
  assert.equal(made.secrets.size, before.size + 1);
});

test("a secret keeper that never says what it is holds up no key for long, and no place is guessed", async () => {
  const made = makeWorld(
    { allow_logins: [PERSON], public_address: ADDRESS },
    ({ functionId }, proceed) =>
      functionId === "configuration::list" ? Effect.never : proceed
  );
  const { close, run } = open(made);
  onTestFinished(close);
  const exit = await run(
    withDoor(
      Effect.gen(function* slowKeeper() {
        const posted = yield* Effect.forkChild(post());
        yield* TestClock.adjust("1 minute");
        return yield* Fiber.join(posted);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status_code, 200);
  assert.match(
    exit.value.body,
    /Saved in the place this server keeps new secrets/u
  );
});

const secret = Redacted.make(KEY);
const lost = Effect.die(new Error("the answer was lost"));

test("a write that landed but failed leaves nothing saved, and another's value alone", async () => {
  for (const there of [KEY, "someone else's"]) {
    const { made, run } = world();
    made.secrets.set(NAME, there);
    made.failNextWrite = true;
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const exit = await run(
      saveThenKeep(NAME, secret, { keep: lost, undo: Effect.void })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(exit.value, "not_saved");
    assert.equal(made.secrets.get(NAME), there === KEY ? undefined : there);
  }
});

test("a key is taken out again only once its client was not kept or was undone", async () => {
  for (const { became, keep, undo } of [
    { became: "not_kept", keep: Effect.succeed(false), undo: lost },
    { became: "not_kept", keep: lost, undo: Effect.void },
    { became: "unclear", keep: lost, undo: lost },
    { became: "saved", keep: Effect.succeed(true), undo: lost },
  ]) {
    const { made, run } = world();
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const exit = await run(saveThenKeep(NAME, secret, { keep, undo }));
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(exit.value, became);
    assert.equal(made.secrets.has(NAME), became !== "not_kept", became);
  }
});

test("a key connect lost track of is answered as one that may work, for good, and stays saved", async () => {
  // The write and its undo both fail in the state worker, as when it goes away halfway.
  const made = makeWorld(
    { allow_logins: [PERSON], public_address: ADDRESS },
    ({ functionId }, proceed) =>
      functionId === stateSwap.id || functionId === stateTake.id
        ? Effect.die(new Error("the state worker is gone"))
        : proceed
  );
  const { close, run } = open(made);
  onTestFinished(close);
  const exit = await run(withDoor(post()));
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { body, status_code } = exit.value;
  assert.equal(status_code, 500);
  const answer = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ over: Schema.Literal(true), reason: Schema.String })
    )
  )(body);
  assert.match(answer.reason, /may or may not work/u);
  assert.ok(!body.includes(KEY));
  assert.ok([...made.secrets.values()].includes(KEY));
});

test("a blind request makes no key: the token must be the one this login's page was given, once", async () => {
  const { made, run } = world({ allow_logins: [PERSON, "two@example.com"] });
  const before = made.secrets.size;
  const exit = await run(
    withDoor(
      Effect.gen(function* blind() {
        const page = yield* agentKeyPageLive.handler({
          headers: LOGIN,
          query_params: {},
        });
        const token = tokenOf(page.body);
        const inAddress = yield* agentKeyMadePageLive.handler({
          headers: { ...FROM_PAGE, "content-length": "2" },
          method: "POST",
          query_params: { ...LAPTOP, token },
          request_body: bodyOf("{}"),
        });
        const without = yield* post({ ...LAPTOP, token: "" });
        const guessed = yield* post({ ...LAPTOP, token: "A".repeat(32) });
        const others = yield* post(LAPTOP, {
          ...FROM_PAGE,
          "tailscale-user-login": "two@example.com",
        });
        const none = yield* kept;
        const first = yield* post({ ...LAPTOP, token });
        const replayed = yield* post({
          ...LAPTOP,
          key: "0".repeat(64),
          label: "Second",
          token,
        });
        return {
          none,
          statuses: [inAddress, without, guessed, others, first, replayed].map(
            ({ status_code }) => status_code
          ),
          after: yield* kept,
        };
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    none: [],
    statuses: [403, 403, 403, 403, 200, 403],
    after: ["Laptop"],
  });
  assert.equal(made.secrets.size, before + 1);
});

test("with no door address neither the page nor its answer makes a key", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* closed() {
      const page = yield* agentKeyPageLive.handler({
        headers: LOGIN,
        query_params: {},
      });
      return { answer: yield* post(), ids: yield* kept, page };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, ids, page } = exit.value;
  assert.deepEqual([page.status_code, answer.status_code], [404, 404]);
  assert.deepEqual(ids, []);
});

test("the page can be neither framed nor scripted by another, and runs one script of its own", async () => {
  const { run } = world();
  const read = agentKeyPageLive.handler({ headers: LOGIN, query_params: {} });
  const exit = await run(withDoor(Effect.all([read, read])));
  assert.ok(Exit.isSuccess(exit), String(exit));
  const nonces = exit.value.map(({ body, headers }) => {
    const policy = headers["content-security-policy"] ?? "";
    assert.match(policy, /default-src 'none'/u);
    assert.match(policy, /frame-ancestors 'none'/u);
    assert.match(policy, /form-action 'none'/u);
    assert.match(policy, /connect-src 'self'/u);
    assert.equal(headers["cache-control"], "no-store");
    assert.equal(body.split("<script").length, 2);
    const nonce = /script-src 'nonce-(?<nonce>[^']+)'/u.exec(policy)?.groups
      ?.nonce;
    assert.ok(nonce !== undefined && body.includes(`nonce="${nonce}"`));
    return nonce;
  });
  assert.notEqual(nonces[0], nonces[1]);
});

test.each([
  ["no login", { origin: ADDRESS, "sec-fetch-site": "same-origin" }],
  [
    "someone else's login",
    { ...FROM_PAGE, "tailscale-user-login": "guest@example.com" },
  ],
  // iii's console on the same machine: another port is another origin.
  ["a console page", { ...FROM_PAGE, origin: `${ADDRESS}:3113` }],
  ["another site", { ...FROM_PAGE, origin: "https://example.org" }],
  [
    "a request that is the same site only",
    { ...FROM_PAGE, "sec-fetch-site": "same-site" },
  ],
  ["no origin", LOGIN],
])("%s adds no key", async (_who, headers) => {
  const { run } = world();
  const exit = await run(
    withDoor(Effect.all([post(undefined, headers), kept]))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [answer, ids] = exit.value;
  assert.equal(answer.status_code, 403);
  assert.deepEqual(ids, []);
});

const openAs = (headers: Record<string, string>) =>
  agentKeyPageLive.handler({ headers, query_params: {} });

test("the page itself refuses a stranger and a login nobody vouches for", async () => {
  const { run } = world();
  const refusal = Option.some({
    code: "self_fetch" as const,
    reason: "web reaches this server.",
  });
  const exit = await run(
    withDoor(
      Effect.all([
        openAs({}),
        openAs({ "tailscale-user-login": "guest@example.com" }),
        openAs(LOGIN).pipe(
          Effect.provideService(SelfFetch, {
            check: Effect.succeed(refusal),
            last: Effect.succeed(refusal),
          })
        ),
      ])
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.map(({ body, status_code }) => [status_code, tokenOf(body)]),
    [
      [403, ""],
      [403, ""],
      [503, ""],
    ]
  );
});

test("no key is made off the tailnet, with nobody named, or while a login proves nobody", async () => {
  for (const options of [
    { public_address: "https://connect.example.org" },
    { allow_logins: [] },
  ]) {
    const { run } = world(options);
    // oxlint-disable-next-line no-await-in-loop -- one world after the other
    const exit = await run(withDoor(Effect.all([post(), kept])));
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(exit.value[0].status_code, 403);
    assert.deepEqual(exit.value[1], []);
  }
  const { run } = world();
  const refusal = Option.some({
    code: "http_exposed" as const,
    reason: "The http worker answers around the front.",
  });
  const exit = await run(
    withDoor(Effect.all([post(), kept])).pipe(
      Effect.provideService(SelfFetch, {
        check: Effect.succeed(refusal),
        last: Effect.succeed(refusal),
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value[0].status_code, 503);
  assert.deepEqual(exit.value[1], []);
});

test("a label or key the page would not send adds nothing, and one key is one client", async () => {
  const { run } = world();
  const exit = await run(
    withDoor(
      Effect.gen(function* odd() {
        const bad = yield* Effect.all([
          post({ ...LAPTOP, key: KEY, label: "  " }),
          post({ ...LAPTOP, key: KEY, label: "x".repeat(201) }),
          post({ ...LAPTOP, key: KEY.toUpperCase(), label: "Laptop" }),
          post({ ...LAPTOP, key: "", label: "Laptop" }),
        ]);
        const first = yield* post();
        const again = yield* post({ ...LAPTOP, key: KEY, label: "Other" });
        const other = yield* post({
          ...LAPTOP,
          key: "0".repeat(64),
          label: "Laptop",
        });
        return {
          again: again.status_code,
          bad: bad.map(({ status_code }) => status_code),
          first: first.status_code,
          ids: yield* kept,
          other: other.status_code,
        };
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    again: 409,
    bad: [400, 400, 400, 400],
    first: 200,
    ids: ["Laptop", "Laptop"],
    other: 200,
  });
});

test.each(["browser:another-page", "another-worker", "connect", "harness"])(
  "called as a function by %s, the page adds no key whatever headers it is given",
  async (worker) => {
    const made = makeWorld({
      allow_logins: [PERSON],
      caller: { worker },
      public_address: ADDRESS,
    });
    const live = serve(agentKeyPageLive, agentKeyMadePageLive).pipe(
      Layer.provideMerge(made.layer)
    );
    const [page, answer, records] = await Effect.runPromise(
      Effect.all([
        call(agentKeyPage, { headers: LOGIN, query_params: {} }),
        call(agentKeyMadePage, {
          headers: FROM_PAGE,
          method: "POST",
          query_params: LAPTOP,
        }),
        call(stateList, { scope: "connect.mcp-clients" }),
      ]).pipe(Effect.provide(live))
    );
    assert.deepEqual([page.status_code, answer.status_code], [403, 403]);
    assert.deepEqual(records, []);
  }
);

test("the longest list a key may have is read whole, and a longer form is refused as too long", async () => {
  const longest = Array.from(
    { length: 256 },
    (_, n) => `a${"::b".repeat(41)}${String(n).padStart(4, "0")}`
  );
  assert.ok(longest.every(({ length }) => length === 128));
  const { run } = world();
  const exit = await run(
    withDoor(
      Effect.gen(function* long() {
        const fits = yield* post({
          ...LAPTOP,
          functions: longest.join("\r\n"),
          limit: "only",
        });
        const over = yield* post({
          ...LAPTOP,
          functions: "x".repeat(98_304),
          key: "0".repeat(64),
          limit: "only",
        });
        return { fits, over, shown: yield* mcpClientsShownLive.handler({}) };
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { fits, over, shown } = exit.value;
  assert.equal(fits.status_code, 200);
  assert.deepEqual(
    shown.clients.map(({ functions }) => functions),
    [longest]
  );
  assert.equal(over.status_code, 413);
  assert.match(over.body, /too long/u);
});

test("no function of connect makes a client of the door: only listing, showing and taking back are left", () => {
  const source = readFileSync(
    new URL("../src/contracts.ts", import.meta.url),
    "utf-8"
  );
  assert.deepEqual(
    [...source.matchAll(/id: "(?<id>connect::mcp-clients::[^"]+)"/gu)]
      .map(({ groups }) => groups?.id ?? "")
      .toSorted((a, b) => a.localeCompare(b)),
    [
      "connect::mcp-clients::list",
      "connect::mcp-clients::revoke",
      "connect::mcp-clients::shown",
    ]
  );
});

test("a key held to a list is kept with exactly that list, and one without says so", async () => {
  const { run } = world();
  const exit = await run(
    withDoor(
      Effect.gen(function* held() {
        const answer = yield* post({
          ...LAPTOP,
          functions: `\r\n ${HOLIDAYS} \r\nswiss-open-data::geo::layers\n`,
          limit: "only",
        });
        yield* post({ ...LAPTOP, key: "0".repeat(64), label: "Desk" });
        const shown = yield* mcpClientsShownLive.handler({});
        return { shown: shown.clients, status: answer.status_code };
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status, 200);
  assert.deepEqual(
    exit.value.shown.map(({ functions, label }) => [label, functions]),
    [
      ["Desk", undefined],
      ["Laptop", [HOLIDAYS, "swiss-open-data::geo::layers"]],
    ]
  );
});

test.each([
  ["no choice at all", { limit: "" }],
  ["a choice nobody offered", { limit: "some" }],
  ["an empty list", { functions: " \n ", limit: "only" }],
  ["a list left out", { limit: "only" }],
  ["a pattern", { functions: "swiss-open-data::*", limit: "only" }],
  ["a bare word", { functions: "swiss-open-data", limit: "only" }],
  ["two on one line", { functions: `${HOLIDAYS}, a::b`, limit: "only" }],
  ["the same one twice", { functions: `a::b\na::b`, limit: "only" }],
  [
    "more than the door takes",
    {
      functions: Array.from({ length: 257 }, (_, n) => `a::b${n}`).join("\n"),
      limit: "only",
    },
  ],
  ["a list beside everything", { functions: HOLIDAYS, limit: "all" }],
])("%s makes no key, never one for everything", async (_what, limit) => {
  const { made, run } = world();
  const before = made.secrets.size;
  const exit = await run(
    withDoor(Effect.all([post({ ...LAPTOP, ...limit }), kept]))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value[0].status_code, 400);
  assert.deepEqual(exit.value[1], []);
  assert.equal(made.secrets.size, before);
});

const DESK = { ...LAPTOP, functions: HOLIDAYS, limit: "only" };
const markIn = (body: string) =>
  /name="was" value="(?<mark>[^"]+)"/u.exec(body)?.groups?.mark ?? "";

/** The one key's row, as the console shows it. */
const row = mcpClientsShownLive.handler({}).pipe(
  Effect.map(({ clients }) => {
    const [first] = clients;
    assert.ok(first && clients.length === 1);
    return first;
  })
);

const openList = (client: string, headers: Record<string, string> = LOGIN) =>
  agentKeyPageLive.handler({ headers, query_params: { client } });

/** What the list page of `client` posts, over what its own page filled in. */
const change = (
  client: string,
  fields: Record<string, string>,
  headers: Record<string, string> = FROM_PAGE
) =>
  Effect.gen(function* changed() {
    const { body } = yield* openList(client);
    const { length, request_body } = formBody({
      client,
      limit: "only",
      token: tokenOf(body),
      was: markIn(body),
      ...fields,
    });
    return yield* agentKeyMadePageLive.handler({
      headers: { ...headers, "content-length": length },
      method: "POST",
      query_params: {},
      request_body,
    });
  });

test("a person changes a key's list: the door gets the new one for the same key, and nothing is saved anew", async () => {
  const { made, run } = world();
  const exit = await run(
    withDoor(
      Effect.gen(function* edit() {
        yield* post(DESK);
        const before = yield* row;
        const secrets = new Map(made.secrets);
        const page = yield* openList(before.id);
        const answer = yield* change(before.id, {
          functions: "todoist::tasks::list\r\ngoogle-calendar::agenda",
        });
        const { clients } = yield* mcpClientsListLive
          .handler({ supports_functions: true })
          .pipe(asDoor);
        return { after: yield* row, answer, before, clients, page, secrets };
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, answer, before, clients, page, secrets } = exit.value;
  const edit = new URL(before.edit ?? "");
  assert.equal(edit.origin, ADDRESS);
  assert.equal(edit.pathname, "/connect/agents/new");
  assert.equal(edit.searchParams.get("client"), before.id);
  assert.equal(page.status_code, 200);
  assert.ok(page.body.includes(HOLIDAYS) && page.body.includes("Laptop"));
  assert.ok(!page.body.includes(DIGEST));
  assert.equal(answer.status_code, 200);
  assert.match(answer.body, /Laptop may use 2 functions/u);
  const functions = ["todoist::tasks::list", "google-calendar::agenda"];
  assert.deepEqual(after, { ...before, functions });
  assert.deepEqual(clients, [
    { digest: DIGEST, functions, id: before.id, label: "Laptop" },
  ]);
  assert.deepEqual(made.secrets, secrets);
});

test("of two pages open on one list the later save changes nothing, and neither does one after Revoke", async () => {
  const { run } = world();
  const exit = await run(
    withDoor(
      Effect.gen(function* twice() {
        yield* post(DESK);
        const { id } = yield* row;
        const was = markIn((yield* openList(id)).body);
        const first = yield* change(id, { functions: "a::b", was });
        const second = yield* change(id, { functions: "a::c", was });
        const { functions } = yield* row;
        // Revoked while the page is open: the save must not bring the key back.
        const { body } = yield* openList(id);
        yield* mcpClientsRevokeLive.handler({ id });
        const late = yield* change(id, {
          functions: "a::d",
          token: tokenOf(body),
          was: markIn(body),
        });
        const gone = yield* openList(id);
        const none = yield* openList("");
        return {
          functions,
          left: yield* kept,
          statuses: [first, second, late, gone, none].map(
            ({ status_code }) => status_code
          ),
        };
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    functions: ["a::b"],
    left: [],
    statuses: [200, 409, 404, 404, 404],
  });
});

test.each([
  ["an empty list", { functions: " " }],
  ["everything", { functions: "", limit: "all" }],
  ["no choice", { limit: "" }],
  ["a pattern", { functions: "gmail::*" }],
  ["the same one twice", { functions: "a::b\na::b" }],
])("%s changes no list", async (_what, fields) => {
  const { run } = world();
  const exit = await run(
    withDoor(
      Effect.gen(function* odd() {
        yield* post(DESK);
        const { id } = yield* row;
        const answer = yield* change(id, fields);
        return {
          functions: (yield* row).functions,
          status: answer.status_code,
        };
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { functions: [HOLIDAYS], status: 400 });
});

test("a list is changed only by its own page's answer, from the person it was shown to", async () => {
  const { run } = world({ allow_logins: [PERSON, "two@example.com"] });
  const exit = await run(
    withDoor(
      Effect.gen(function* blind() {
        yield* post(DESK);
        const { id } = yield* row;
        const functions = "a::b";
        const making = yield* agentKeyPageLive.handler({
          headers: LOGIN,
          query_params: {},
        });
        const listPage = yield* openList(id);
        const answers = yield* Effect.all([
          change(id, { functions, token: "" }),
          // A token of the page that makes keys, and this page's own used to make one.
          change(id, { functions, token: tokenOf(making.body) }),
          post({ ...LAPTOP, token: tokenOf(listPage.body) }),
          change(id, { functions }, LOGIN),
          change(
            id,
            { functions },
            { ...FROM_PAGE, origin: `${ADDRESS}:3113` }
          ),
          change(
            id,
            { functions },
            { ...FROM_PAGE, "tailscale-user-login": "two@example.com" }
          ),
          change(
            id,
            { functions },
            { ...FROM_PAGE, "tailscale-user-login": "guest@example.com" }
          ),
          openList(id, {}),
          openList(id, { "tailscale-user-login": "guest@example.com" }),
        ]);
        return {
          functions: (yield* row).functions,
          shown: answers.some(({ body }) => body.includes(HOLIDAYS)),
          statuses: answers.map(({ status_code }) => status_code),
        };
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    functions: [HOLIDAYS],
    shown: false,
    statuses: Array.from({ length: 9 }, () => 403),
  });
});

/** What another key's list page would carry, asked for `client` instead. */
const changeWith = (page: string, client: string, functions: string) => {
  const { length, request_body } = formBody({
    client,
    functions,
    limit: "only",
    token: tokenOf(page),
    was: markIn(page),
  });
  return agentKeyMadePageLive.handler({
    headers: { ...FROM_PAGE, "content-length": length },
    method: "POST",
    query_params: {},
    request_body,
  });
};

test("a key for everything has no list to change, and is never given one, whatever token asks", async () => {
  const { run } = world();
  const exit = await run(
    withDoor(
      Effect.gen(function* everything() {
        yield* post();
        const { edit, id } = yield* row;
        const page = yield* openList(id);
        yield* post({ ...DESK, key: "0".repeat(64), label: "Desk" });
        const { clients } = yield* mcpClientsShownLive.handler({});
        const other = clients.find(({ label }) => label === "Desk")?.id ?? "";
        const { body } = yield* openList(other);
        const answer = yield* changeWith(body, id, "a::b");
        const after = yield* mcpClientsShownLive.handler({});
        return {
          edit,
          lists: after.clients.map(({ functions, label }) => [
            label,
            functions,
          ]),
          page,
          status: answer.status_code,
        };
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { edit, lists, page, status } = exit.value;
  assert.equal(edit, undefined);
  assert.equal(page.status_code, 409);
  assert.match(page.body, /can’t be narrowed/u);
  assert.equal(status, 404);
  assert.deepEqual(lists, [
    ["Laptop", undefined],
    ["Desk", [HOLIDAYS]],
  ]);
});

test("a list page's token changes a list once", async () => {
  const { run } = world();
  const exit = await run(
    withDoor(
      Effect.gen(function* once() {
        yield* post(DESK);
        const { id } = yield* row;
        const { body } = yield* openList(id);
        const first = yield* changeWith(body, id, HOLIDAYS);
        // The same list again, so nothing but the token can refuse the second.
        const second = yield* changeWith(body, id, HOLIDAYS);
        return [first.status_code, second.status_code];
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, [200, 403]);
});

test.each([
  ["a revoke", "revoke", 404, undefined],
  ["another save", "save", 409, ["c::d"]],
] as const)(
  "%s between the read and the write of a save wins, and the save changes nothing",
  async (_what, kind, status, left) => {
    const scope = "connect.mcp-clients-bounded";
    // Lands in the state worker just before the save's own write does.
    let between = Option.none<Effect.Effect<unknown>>();
    const made = makeWorld(
      { allow_logins: [PERSON], public_address: ADDRESS },
      ({ functionId }, proceed) => {
        if (Option.isNone(between) || functionId !== stateSwap.id) {
          return proceed;
        }
        const first = between.value;
        between = Option.none();
        return first.pipe(Effect.andThen(proceed));
      }
    );
    const { close, run } = open(made);
    onTestFinished(close);
    const exit = await run(
      withDoor(
        Effect.gen(function* race() {
          yield* post(DESK);
          const { id } = yield* row;
          const { body } = yield* openList(id);
          const worker = yield* IIIWorker;
          const value = {
            digest: DIGEST,
            functions: ["c::d"],
            id,
            label: "Laptop",
          };
          between = Option.some(
            (kind === "revoke"
              ? call(stateTake, { key: id, scope })
              : call(stateSet, { key: id, scope, value })
            ).pipe(Effect.orDie, Effect.provideService(IIIWorker, worker))
          );
          const answer = yield* changeWith(body, id, "a::b");
          const { clients } = yield* mcpClientsShownLive.handler({});
          return { clients, status: answer.status_code };
        })
      )
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(exit.value.status, status);
    assert.deepEqual(exit.value.clients[0]?.functions, left);
  }
);

test("a list can be changed while the door has no address, and a key still cannot be made", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* closed() {
      yield* withDoor(post(DESK));
      const { id } = yield* row;
      const answer = yield* change(id, { functions: "a::b" });
      return {
        answer: answer.status_code,
        functions: (yield* row).functions,
        making: (yield* post()).status_code,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    answer: 200,
    functions: ["a::b"],
    making: 404,
  });
});
