// The page where a person makes a coding agent's key (src/agent-key-page.ts): only a person the
// operator named, on connect's tailnet address, through the http worker and from that page itself;
// the key is saved before it works, and no answer holds it; and no function makes one.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { Effect, Exit, Layer, Option, Redacted } from "effect";
import { call, CurrentInvocation, serve } from "iii-effect";
import { stateList } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import {
  agentKeyMadePageLive,
  agentKeyPageLive,
} from "../src/agent-key-page.ts";
import { agentKeyMadePage, agentKeyPage } from "../src/contracts.ts";
import { mcpClientsListLive, mcpClientsShownLive } from "../src/mcp-clients.ts";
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

const LAPTOP = { key: KEY, label: "Laptop" };

const post = (
  fields: Record<string, string> = LAPTOP,
  headers: Record<string, string> = FROM_PAGE
) => {
  const { length, request_body } = formBody(fields);
  return agentKeyMadePageLive.handler({
    headers: { ...headers, "content-length": length },
    method: "POST",
    query_params: {},
    request_body,
  });
};

const kept = mcpClientsShownLive
  .handler({})
  .pipe(Effect.map(({ clients }) => clients.map(({ id }) => id)));

const NAME = "MCP_SERVER_CLIENT_LAPTOP_TOKEN";
const listed = mcpClientsListLive.handler({}).pipe(
  Effect.provideService(CurrentInvocation, {
    caller: {
      function: undefined,
      invocation: undefined,
      worker: "mcp-server",
    },
    functionId: "connect::mcp-clients::list",
    invocationId: "test",
    within: undefined,
  })
);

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
  assert.match(answer.body, new RegExp(`Saved in .+ as ${NAME}\\.`, "u"));
  assert.ok(!answer.body.includes(KEY));
  assert.equal(made.secrets.get(NAME), KEY);
  assert.deepEqual(made.readersOf.get(NAME) ?? [], []);
  assert.deepEqual(clients, [
    { digest: DIGEST, id: "laptop", label: "Laptop" },
  ]);
});

test("a key that is not saved opens nothing, and the page says so", async () => {
  const { made, run } = world();
  made.failNextWrite = true;
  const exit = await run(withDoor(Effect.all([post(), kept])));
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [answer, ids] = exit.value;
  assert.equal(answer.status_code, 503);
  assert.match(answer.body, /could not be saved .+ opens nothing/u);
  assert.deepEqual(ids, []);
  assert.equal(made.secrets.has(NAME), false);
});

test("something already saved under the name is never written over", async () => {
  const { made, run } = world();
  made.secrets.set(NAME, "someone else's");
  const exit = await run(withDoor(Effect.all([post(), kept])));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(made.secrets.get(NAME), "someone else's");
  assert.deepEqual(exit.value[1], ["laptop-2"]);
  assert.equal(made.secrets.get("MCP_SERVER_CLIENT_LAPTOP_2_TOKEN"), KEY);
});

test("a saved key whose client was not kept is taken out again", async () => {
  const { made, run } = world();
  const exit = await run(
    saveThenKeep(NAME, Redacted.make(KEY), Effect.succeed(false))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value, "not_kept");
  assert.equal(made.secrets.has(NAME), false);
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
          post({ key: KEY, label: "  " }),
          post({ key: KEY, label: "x".repeat(201) }),
          post({ key: KEY.toUpperCase(), label: "Laptop" }),
          post({ key: "", label: "Laptop" }),
        ]);
        const first = yield* post();
        const again = yield* post({ key: KEY, label: "Other" });
        const other = yield* post({ key: "0".repeat(64), label: "Laptop" });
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
    ids: ["laptop", "laptop-2"],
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
