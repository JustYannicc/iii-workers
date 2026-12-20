// A file's bytes at an origin beside the API (api.media_origins), as Google Photos' Picker hands a
// picked item at a baseUrl that wants the account's bearer token: against the stand-in service and a
// local server standing in for the media origin.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";

import { Effect, Exit, Schema, Struct } from "effect";
import { onTestFinished, test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import { sendAs } from "../src/api.ts";
import type { OAuthService } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { recordingTracer } from "./listed-world.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

interface Reply {
  readonly status: number;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/** What the media origin answers next. */
interface MediaState {
  reply: Reply;
}

/** A server on this machine that answers `reply` and keeps what reached it. */
const startMedia = async () => {
  const reached: { path: string; headers: IncomingHttpHeaders }[] = [];
  const state: MediaState = {
    reply: { body: "picked-bytes", status: 200 },
  };
  const server = createServer((request, response) => {
    reached.push({ headers: request.headers, path: request.url ?? "" });
    response.writeHead(state.reply.status, {
      "content-type": "image/jpeg",
      ...state.reply.headers,
    });
    response.end(state.reply.body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return { origin: `http://127.0.0.1:${port}`, reached, server, state };
};

const media = await startMedia();

/** An origin nothing listens at: a server started and closed again. */
const closed = await startMedia();
closed.server.close();
await once(closed.server, "close");

const service: OAuthService = {
  ...provider.service,
  api: {
    ...provider.service.api,
    headers: { "x-api-version": "2" },
    media_origins: [media.origin, closed.origin],
    token_refused: { field: "error", values: ["invalid_auth"] },
  },
};

const ITEM = "AF1QipPickedItem=d";
const picked = (origin = media.origin) =>
  ({
    answer: "base64",
    media: { origin },
    method: "GET",
    params: { item: ITEM },
    path: "/lr/{+item}",
    service: "tasks",
  }) as const;

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

/** Connects the account, sets the media origin's answer, and makes one request. */
const fetchPicked = async (
  reply: Reply,
  input: Parameters<typeof requestLive.handler>[0] = picked(),
  most?: number,
  before: () => void = () => {}
) => {
  media.state.reply = reply;
  const { close, run } = open(
    makeWorld(most === undefined ? {} : { most_answer_megabytes: most })
  );
  onTestFinished(close);
  const { traced, tracer } = recordingTracer();
  const exit = await run(
    Effect.gen(function* picks() {
      yield* connect(provider, "main", service);
      const reachedBefore = media.reached.length;
      const apiBefore = provider.apiCalls.length;
      const refreshes = provider.refreshRequests;
      before();
      const used = yield* Effect.exit(
        requestLive.handler(input).pipe(Effect.withTracer(tracer))
      );
      return {
        account: (yield* findAccount("tasks", "main")).status,
        api: provider.apiCalls.slice(apiBefore),
        reached: media.reached.slice(reachedBefore),
        refreshes: provider.refreshRequests - refreshes,
        used,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return { ...exit.value, traced };
};

test("a picked item's bytes come back with the account's own token, and nothing else of the description's", async () => {
  const { reached, used } = await fetchPicked({
    body: "picked-bytes",
    status: 200,
  });
  assert.ok(Exit.isSuccess(used), String(used));
  assert.equal(used.value.status, 200);
  assert.equal(used.value.content_type, "image/jpeg");
  const body = Schema.decodeUnknownSync(Schema.String)(used.value.body);
  assert.equal(Buffer.from(body, "base64").toString(), "picked-bytes");
  const [one] = reached;
  assert.equal(reached.length, 1);
  assert.equal(one?.path, `/lr/${ITEM}`);
  assert.equal(one.headers.authorization, `Bearer ${provider.accessToken}`);
  assert.equal(one.headers["x-api-version"], undefined);
  assert.equal(one.headers.accept, "*/*", "bytes of any type, not JSON");
});

test("a span names the template, never the item's path", async () => {
  const { traced, used } = await fetchPicked({ body: "x", status: 200 });
  assert.ok(Exit.isSuccess(used), String(used));
  assert.ok(
    traced.includes("span GET /lr/<raw path> (client)"),
    traced.join("\n")
  );
  assert.deepEqual(
    traced.filter((each) => each.includes("AF1Qip")),
    []
  );
});

test("a 401 from the media origin with a healthy identity answer leaves the account connected", async () => {
  const { account, api, refreshes, used } = await fetchPicked({
    body: "{}",
    status: 401,
  });
  assert.ok(Exit.isSuccess(used), String(used));
  assert.equal(used.value.status, 401, "the original refusal");
  assert.equal(account, "connected");
  assert.equal(refreshes, 0);
  assert.deepEqual(
    api,
    ["GET /api/me"],
    "confirmed at the identity endpoint once"
  );
});

test("a 401 from the media origin with an expired token renews it and asks the media origin again with the new one", async () => {
  const { reached, refreshes, used } = await fetchPicked(
    { body: "{}", status: 401 },
    picked(),
    undefined,
    provider.expireAccessToken
  );
  assert.ok(Exit.isSuccess(used), String(used));
  assert.equal(refreshes, 1);
  assert.equal(reached.length, 2, "once with each token");
  const [first, again] = reached;
  assert.notEqual(first?.headers.authorization, again?.headers.authorization);
  assert.equal(again?.headers.authorization, `Bearer ${provider.accessToken}`);
  assert.equal(again.path, `/lr/${ITEM}`, "at the media origin, not the API");
});

test("a 401 from the media origin once the app was removed signs the account out", async () => {
  const { account, reached, used } = await fetchPicked(
    { body: "{}", status: 401 },
    picked(),
    undefined,
    () => {
      provider.expireAccessToken();
      provider.revoked = true;
    }
  );
  provider.revoked = false;
  assert.equal(failure(used)._tag, "SignInRequired");
  assert.equal(account, "needs_sign_in");
  assert.equal(reached.length, 1);
});

test("a media origin added after the account turned the service on asks it to sign in again before the token goes there", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const before: OAuthService = {
    ...service,
    api: { ...service.api, media_origins: [closed.origin] },
  };
  const exit = await run(
    Effect.gen(function* added() {
      yield* connect(provider, "main", before);
      yield* services.set(service.id, service);
      const reached = media.reached.length;
      const used = yield* Effect.exit(requestLive.handler(picked()));
      return { reached: media.reached.length - reached, used };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(failure(exit.value.used)._tag, "SignInRequired");
  assert.equal(exit.value.reached, 0);
});

test("a body naming the token refused is content there, never a refusal", async () => {
  const { account, api, used } = await fetchPicked({
    body: JSON.stringify({ error: "invalid_auth" }),
    headers: { "content-type": "application/json" },
    status: 200,
  });
  assert.ok(Exit.isSuccess(used), String(used));
  assert.equal(used.value.status, 200);
  assert.equal(account, "connected");
  assert.deepEqual(api, []);
});

test("a redirect from the media origin is the answer, never followed", async () => {
  const away = provider.away.length;
  const { reached, used } = await fetchPicked({
    body: "",
    headers: { location: `${provider.service.api.base_url}/open/headers` },
    status: 302,
  });
  assert.ok(Exit.isSuccess(used), String(used));
  assert.equal(used.value.status, 302);
  assert.equal(reached.length, 1);
  assert.equal(provider.away.length, away);
});

test("an answer past most_answer_megabytes is refused, as a download is", async () => {
  const { used } = await fetchPicked(
    { body: "x".repeat(1000), status: 200 },
    picked(),
    0.0001
  );
  assert.equal(failure(used)._tag, "AnswerTooLarge");
});

test("a media origin that does not answer fails without its address or the item's path", async () => {
  const { used } = await fetchPicked(
    { body: "", status: 200 },
    picked(closed.origin)
  );
  const failed = failure(used);
  assert.equal(failed._tag, "ServiceUnavailable");
  const said = JSON.stringify(failed) + failed.message;
  assert.doesNotMatch(said, /127\.0\.0\.1|AF1Qip|\/lr\//u);
});

const refusedRequests = {
  "an origin the description does not list": {
    ...picked(),
    media: { origin: "https://media.example.com" },
  },
  "the API's own origin": {
    ...picked(),
    media: { origin: provider.service.api.base_url },
  },
  "a POST": { ...picked(), method: "POST" },
  "an answer as JSON": { ...picked(), answer: "json" },
  "no answer named": Struct.omit(picked(), ["answer"]),
  "a body": { ...picked(), body: { a: 1 } },
  bytes: { ...picked(), body_base64: "AA==", content_type: "image/png" },
  "a query": { ...picked(), query: { size: "w100" } },
  "a plain path": { ...Struct.omit(picked(), ["params"]), path: `/lr/${ITEM}` },
  "a plain path and empty params": {
    ...picked(),
    params: {},
    path: `/lr/${ITEM}`,
  },
  "a target": { ...picked(), target: "server-1" },
} as const;

for (const [kind, input] of Object.entries(refusedRequests)) {
  test(`a media request with ${kind} is refused before anything is sent`, async () => {
    const { api, reached, used } = await fetchPicked(
      { body: "x", status: 200 },
      input
    );
    assert.equal(failure(used)._tag, "RequestRefused");
    assert.deepEqual(reached, []);
    assert.deepEqual(api, []);
  });
}

test("sendAs refuses an origin the description does not list, before any token is read", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* direct() {
      yield* connect(provider, "main", service);
      const record = yield* findAccount("tasks", "main");
      const reached = media.reached.length;
      const used = yield* Effect.exit(
        sendAs(provider.service, record, picked())
      );
      return { reached: media.reached.length - reached, used };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(failure(exit.value.used)._tag, "RequestRefused");
  assert.equal(exit.value.reached, 0);
});
