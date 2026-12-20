// A file's bytes at an origin beside the API (api.media_origins), as Google Photos' Picker hands a
// picked item at a baseUrl that wants the account's bearer token: against the stand-in service and an
// in-memory response standing in for the media origin.
import assert from "node:assert/strict";

import { Effect, Exit, Schema, Struct } from "effect";
import { FetchHttpClient } from "effect/http";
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

const media = "https://media.example.com";
const closed = "https://offline.example.com";
const reachedMedia: { path: string; headers: Record<string, string> }[] = [];

/** Only the local OAuth provider uses the network. Media replies carry no content length by default. */
const answerMedia = (reply: Reply) =>
  Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
    const sent = new Request(input, init);
    const url = new URL(sent.url);
    if (url.origin === new URL(provider.service.api.base_url).origin) {
      return await fetch(sent);
    }
    if (url.origin !== media) {
      throw new TypeError("offline");
    }
    reachedMedia.push({
      path: url.pathname + url.search,
      headers: Object.fromEntries(sent.headers),
    });
    return new Response(reply.body, {
      headers: { "content-type": "image/jpeg", ...reply.headers },
      status: reply.status,
    });
  });

const service: OAuthService = {
  ...provider.service,
  api: {
    ...provider.service.api,
    headers: { "x-api-version": "2" },
    media_origins: [media, closed],
    token_refused: { field: "error", values: ["invalid_auth"] },
  },
};

const ITEM = "AF1QipPickedItem=d";
const picked = (origin = media) =>
  ({
    answer: "base64",
    media: { origin },
    method: "GET",
    params: { item: ITEM },
    path: "/ppa/{+item}",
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
  const { close, run } = open(
    makeWorld(most === undefined ? {} : { most_answer_megabytes: most })
  );
  onTestFinished(close);
  const { traced, tracer } = recordingTracer();
  const exit = await run(
    Effect.gen(function* picks() {
      yield* connect(provider, "main", service);
      const reachedBefore = reachedMedia.length;
      const apiBefore = provider.apiCalls.length;
      const refreshes = provider.refreshRequests;
      before();
      const used = yield* Effect.exit(
        requestLive
          .handler(input)
          .pipe(answerMedia(reply), Effect.withTracer(tracer))
      );
      return {
        account: (yield* findAccount("tasks", "main")).status,
        api: provider.apiCalls.slice(apiBefore),
        reached: reachedMedia.slice(reachedBefore),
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
  assert.equal(one?.path, `/ppa/${ITEM}`);
  assert.equal(one.headers.authorization, `Bearer ${provider.accessToken}`);
  assert.equal(one.headers["x-api-version"], undefined);
  assert.equal(one.headers.accept, "*/*", "bytes of any type, not JSON");
});

test("a span names the template, never the item's path", async () => {
  const { traced, used } = await fetchPicked({ body: "x", status: 200 });
  assert.ok(Exit.isSuccess(used), String(used));
  assert.ok(
    traced.includes("span GET /ppa/<raw path> (client)"),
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
  assert.equal(again.path, `/ppa/${ITEM}`, "at the media origin, not the API");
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
    api: { ...service.api, media_origins: [closed] },
  };
  const exit = await run(
    Effect.gen(function* added() {
      yield* connect(provider, "main", before);
      yield* services.set(service.id, service);
      const reached = reachedMedia.length;
      const used = yield* Effect.exit(
        requestLive
          .handler(picked())
          .pipe(answerMedia({ body: "", status: 200 }))
      );
      return { reached: reachedMedia.length - reached, used };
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

test("an announced size past most_answer_megabytes is refused before the body", async () => {
  const { used } = await fetchPicked(
    { body: "x", headers: { "content-length": "1000" }, status: 200 },
    picked(),
    0.0001
  );
  assert.equal(failure(used)._tag, "AnswerTooLarge");
});

test("a stream without a content length is stopped at most_answer_megabytes", async () => {
  const { used } = await fetchPicked(
    { body: "x".repeat(1000), status: 200 },
    picked(),
    0.0001
  );
  assert.equal(failure(used)._tag, "AnswerTooLarge");
});

test("a media origin that does not answer fails without its address or the item's path", async () => {
  const { used } = await fetchPicked({ body: "", status: 200 }, picked(closed));
  const failed = failure(used);
  assert.equal(failed._tag, "ServiceUnavailable");
  const said = JSON.stringify(failed) + failed.message;
  assert.doesNotMatch(said, /offline\.example\.com|AF1Qip|\/ppa\//u);
});

const refusedRequests = {
  "an origin the description does not list": {
    ...picked(),
    media: { origin: "https://other.example.com" },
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
  "a content type alone": { ...picked(), content_type: "image/png" },
  "a query": { ...picked(), query: { size: "w100" } },
  "a plain path": {
    ...Struct.omit(picked(), ["params"]),
    path: `/ppa/${ITEM}`,
  },
  "a plain path and empty params": {
    ...picked(),
    params: {},
    path: `/ppa/${ITEM}`,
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
      const reached = reachedMedia.length;
      const used = yield* Effect.exit(
        sendAs(provider.service, record, picked()).pipe(
          answerMedia({ body: "", status: 200 })
        )
      );
      return { reached: reachedMedia.length - reached, used };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(failure(exit.value.used)._tag, "RequestRefused");
  assert.equal(exit.value.reached, 0);
});
