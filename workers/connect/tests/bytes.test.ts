// What travels through connect::request besides JSON: files both ways, an answer too large to
// hand on, redirects, and a credential the service echoes, against the stand-in service.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Exit, Schema } from "effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import { withheldAt } from "../src/api.ts";
import { Withheld } from "../src/contracts.ts";
import { namedRedirect, requestLive } from "../src/functions.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { FILE, startProvider } from "./provider.ts";

const provider = await startProvider();

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

test("a file comes back byte for byte, base64-encoded, with its type", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* download() {
      yield* connect(provider, "main");
      return yield* requestLive.handler({
        answer: "base64",
        method: "GET",
        path: "/api/file",
        service: "tasks",
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.content_type, "image/png");
  assert.ok(typeof exit.value.body === "string");
  assert.deepEqual(Buffer.from(exit.value.body, "base64"), FILE);
});

test("an answer with no body, such as a delete's 204, is an empty answer, not a failure", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* remove() {
      yield* connect(provider, "main");
      const json = yield* requestLive.handler({
        method: "DELETE",
        path: "/api/gone",
        service: "tasks",
      });
      const bytes = yield* requestLive.handler({
        answer: "base64",
        method: "DELETE",
        path: "/api/gone",
        service: "tasks",
      });
      return { bytes, json };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.json.status, 204);
  assert.equal(exit.value.json.body, null);
  assert.equal(exit.value.bytes.status, 204);
  assert.equal(exit.value.bytes.body, "");
});

test("bytes sent as base64 arrive as they are, with their type", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* upload() {
      yield* connect(provider, "main");
      return yield* requestLive.handler({
        body_base64: FILE.toString("base64"),
        content_type: "image/png",
        method: "POST",
        path: "/api/upload",
        service: "tasks",
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value.body, {
    bytes: FILE.length,
    sha256: createHash("sha256").update(FILE).digest("hex"),
    type: "image/png",
  });
});

test("JSON and bytes in one request are refused before anything is sent", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* both() {
      yield* connect(provider, "main");
      const sent = provider.apiCalls.length;
      const result = yield* Effect.exit(
        requestLive.handler({
          body: { a: 1 },
          body_base64: "AAAA",
          content_type: "application/octet-stream",
          method: "POST",
          path: "/api/upload",
          service: "tasks",
        })
      );
      return { result, sent: provider.apiCalls.length - sent };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(failure(exit.value.result)._tag, "RequestRefused");
  assert.equal(exit.value.sent, 0);
});

test("an answer larger than the setting is refused with its size", async () => {
  // About 100 bytes, less than the file.
  const { close, run } = open(makeWorld({ most_answer_megabytes: 0.0001 }));
  const exit = await run(
    Effect.gen(function* tooLarge() {
      yield* connect(provider, "main");
      return yield* requestLive.handler({
        answer: "base64",
        method: "GET",
        path: "/api/file",
        service: "tasks",
      });
    })
  );
  await close();
  const refused = failure(exit);
  assert.equal(refused._tag, "AnswerTooLarge");
  assert.ok(refused._tag === "AnswerTooLarge" && refused.bytes === FILE.length);
});

const call = (path: string, answer: "base64" | "json" = "json") =>
  requestLive.handler({ answer, method: "GET", path, service: "tasks" });

test("a redirect within the service is followed with the token, a file's elsewhere without it", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* redirects() {
      yield* connect(provider, "main");
      return {
        away: yield* call("/api/away", "base64"),
        hop: yield* call("/api/hop"),
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { away, hop } = exit.value;
  assert.equal(hop.status, 200);
  assert.deepEqual(hop.body, { email: "ada@example.com", id: "u-1" });
  assert.equal(away.status, 200);
  const arrived = provider.away.at(-1);
  assert.ok(arrived !== undefined, "the redirect elsewhere was followed");
  assert.equal(arrived.authorization, undefined);
  assert.doesNotMatch(JSON.stringify(arrived), /access-/u);
});

const ask = (path: string, answer: "base64" | "json" = "json") =>
  requestLive.handler({
    answer,
    method: "GET",
    path,
    redirects: "away",
    service: "tasks",
  });

test("a caller that holds redirects to its own rules is told of one within the service", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* told() {
      yield* connect(provider, "main");
      const before = provider.apiCalls.length;
      const hop = yield* ask("/api/hop");
      const asked = provider.apiCalls.length - before;
      const plain = yield* ask("/api/me");
      const away = yield* ask("/api/away", "base64");
      return { asked, away, hop, plain };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { asked, away, hop, plain } = exit.value;
  assert.equal(hop.status, 302);
  assert.equal(hop.redirect, "/api/me");
  assert.equal(asked, 1, "nothing was asked at the redirect's address");
  assert.equal(plain.status, 200);
  assert.equal(plain.redirect, null);
  // A file's that leaves the service is followed, without the token.
  assert.equal(away.status, 200);
  assert.equal(away.redirect, null);
  assert.equal(provider.away.at(-1)?.authorization, undefined);
});

/** A server here that answers each path as `answer` says, and what reached it. */
const serverHere = async (
  answer: (path: string, token: string) => string | undefined,
  status = 302
) => {
  const seen: { readonly path: string; readonly signed: boolean }[] = [];
  const server = createServer(({ headers, url = "" }, response) => {
    seen.push({ path: url, signed: headers.authorization !== undefined });
    const token = headers.authorization?.replace("Bearer ", "") ?? "";
    const location = answer(url, token);
    response.setHeader("content-type", "application/json");
    if (location !== undefined) {
      response.writeHead(status, { location });
    }
    response.end(JSON.stringify({ email: "ada@example.com", id: "u-1" }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return { origin: `http://127.0.0.1:${port}`, seen, server };
};

test("a redirect that left the service is not named when it comes back, nor a token in one", async () => {
  const { close, run } = open(makeWorld());
  let back = "";
  const abroad = await serverHere(() => back);
  const home = await serverHere((path, token) =>
    new Map([
      ["/api/out", `${abroad.origin}/x`],
      // Round in a circle, so the last answer is a redirect too.
      ["/api/again", "/api/again"],
      ["/api/echoes", `/api/me?key=${token}`],
    ]).get(path)
  );
  back = `${home.origin}/api/again`;
  const exit = await run(
    Effect.gen(function* outAndBack() {
      yield* connect(provider, "main", {
        ...provider.service,
        api: { ...provider.service.api, base_url: home.origin },
      });
      home.seen.length = 0;
      const out = yield* ask("/api/out", "base64");
      const reached = [...home.seen];
      return { echoes: yield* ask("/api/echoes"), out, reached };
    })
  );
  await close();
  home.server.close();
  abroad.server.close();
  assert.ok(Exit.isSuccess(exit));
  const { echoes, out, reached } = exit.value;
  assert.equal(out.redirect, null);
  assert.equal(echoes.redirect, "/api/me?key=[withheld]");
  assert.deepEqual(reached, [
    { path: "/api/out", signed: true },
    ...Array.from({ length: 4 }, () => ({ path: "/api/again", signed: false })),
  ]);
  assert.deepEqual(abroad.seen, [{ path: "/x", signed: false }]);
});

test("what a write carries does not leave the service with a redirect", async () => {
  const { close, run } = open(makeWorld());
  const abroad = await serverHere((path) =>
    new Map<string, string>().get(path)
  );
  const home = await serverHere(
    (path) => (path === "/api/out" ? `${abroad.origin}/x` : undefined),
    307
  );
  const exit = await run(
    Effect.gen(function* writes() {
      yield* connect(provider, "main", {
        ...provider.service,
        api: { ...provider.service.api, base_url: home.origin },
      });
      const asked = {
        path: "/api/out",
        redirects: "away",
        service: "tasks",
      } as const;
      const written = yield* requestLive.handler({
        ...asked,
        body: { name: "x" },
        method: "POST",
      });
      const reached = abroad.seen.length;
      const read = yield* requestLive.handler({
        ...asked,
        answer: "base64",
        method: "GET",
      });
      return { reached, read, written };
    })
  );
  await close();
  home.server.close();
  abroad.server.close();
  assert.ok(Exit.isSuccess(exit));
  const { reached, read, written } = exit.value;
  assert.equal(written.status, 307);
  assert.equal(written.redirect, null);
  assert.equal(reached, 0);
  assert.equal(read.status, 200);
  assert.deepEqual(abroad.seen, [{ path: "/x", signed: false }]);
});

test("no redirect is named for a service that lists items, nor for a media origin", () => {
  const { service } = provider;
  const told = { redirect: "/api/me", status: 302 };
  const named = { redirect: "/api/me" };
  assert.deepEqual(namedRedirect(service, {}, told), named);
  assert.deepEqual(namedRedirect(service, {}, { status: 200 }), {});
  assert.deepEqual(
    namedRedirect(
      service,
      { media: { origin: "https://m.example.com" } },
      told
    ),
    {}
  );
  const lists = {
    ...service,
    api: {
      ...service.api,
      discovered: {
        from: { path: "/api/items" },
        id: "/id",
        origins: "/origins",
        token: "/token",
      },
    },
  };
  // @ts-expect-error -- only whether it lists items counts here.
  assert.deepEqual(namedRedirect(lists, {}, told), {});
});

test("a token the service echoes is blanked out of the answer", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* echoed() {
      yield* connect(provider, "main");
      return yield* call("/api/echo");
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value.body, {
    link: "https://x.example.com/?key=[withheld]",
    token: "[withheld]",
  });
});

test("an answer that does not say its size is stopped once it passes the limit", async () => {
  const { close, run } = open(makeWorld({ most_answer_megabytes: 0.0001 }));
  const exit = await run(
    Effect.gen(function* unannounced() {
      yield* connect(provider, "main");
      return yield* requestLive.handler({
        answer: "base64",
        method: "GET",
        path: "/api/chunked",
        service: "tasks",
      });
    })
  );
  await close();
  assert.equal(failure(exit)._tag, "AnswerTooLarge");
});

test("asking for base64 does not get around withheld fields or blanking", async () => {
  const { close, run } = open(makeWorld());
  const withholding = {
    ...provider.service,
    api: { ...provider.service.api, withhold: ["token"] },
  };
  const exit = await run(
    Effect.gen(function* around() {
      yield* connect(provider, "main", withholding);
      return yield* requestLive.handler({
        answer: "base64",
        method: "GET",
        path: "/api/profile",
        service: "tasks",
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.ok(typeof exit.value.body === "string");
  const decoded: unknown = JSON.parse(
    Buffer.from(exit.value.body, "base64").toString("utf-8")
  );
  assert.deepEqual(decoded, {
    echo: "[withheld]",
    email: "ada@example.com",
    token: "[withheld]",
  });
});

const tokenOf = (body: unknown): unknown =>
  typeof body === "object" && body !== null
    ? (Reflect.get(body, "token") as unknown)
    : undefined;

test("a field withheld by endpoint is removed from that endpoint's answers only", async () => {
  const { close, run } = open(makeWorld());
  const byEndpoint = {
    ...provider.service,
    api: {
      ...provider.service.api,
      withhold: [{ fields: ["token"], path: "/api/*" }, "device_token"],
    },
  };
  const narrow = {
    ...provider.service,
    api: {
      ...provider.service.api,
      withhold: [{ fields: ["token"], path: "/elsewhere" }],
    },
  };
  const exit = await run(
    Effect.gen(function* endpoints() {
      yield* connect(provider, "main", byEndpoint);
      const named = yield* requestLive.handler({
        method: "GET",
        path: "/api/profile",
        service: "tasks",
      });
      yield* services.set(narrow.id, narrow);
      const other = yield* requestLive.handler({
        method: "GET",
        path: "/api/profile",
        service: "tasks",
      });
      return { named, other };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(tokenOf(exit.value.named.body), "[withheld]");
  assert.equal(tokenOf(exit.value.other.body), "permanent-key");
});

test("withhold paths name a path and everything under it, * one segment", () => {
  const entries = [
    "always",
    { fields: ["value"], path: "/api/v4/projects/*/variables" },
  ];
  assert.deepEqual(withheldAt(entries, "/api/v4/projects/7/variables"), [
    "always",
    "value",
  ]);
  assert.deepEqual(
    withheldAt(entries, "/api/v4/projects/7/variables/KEY?x=1"),
    ["always", "value"]
  );
  assert.deepEqual(withheldAt(entries, "/api/v4/projects/7"), ["always"]);
  assert.deepEqual(withheldAt(entries, "/api/v4/projects/7/hooks"), ["always"]);
  // However the path is spelled, as the service reads it.
  for (const spelled of [
    "/api/v4/projects/7/./variables",
    "/api/v4/projects/7/x/../variables",
    "/api/v4/projects/7/%76ariables",
    "/api/v4//projects/7/variables",
    "/api/v4/projects/7/%2e%2E/7/variables",
    "/api/v4/projects/7/variables#x",
    "/api/v4/projects/7/vari\tables",
    "/api/v4/%70rojects/7/variables",
  ]) {
    assert.deepEqual(
      withheldAt(entries, spelled),
      ["always", "value"],
      spelled
    );
  }
});

test("a field withheld at an endpoint stays withheld when a redirect within the service leads there", async () => {
  const { close, run } = open(makeWorld());
  const atMe = {
    ...provider.service,
    api: {
      ...provider.service.api,
      withhold: [{ fields: ["email"], path: "/api/me" }],
    },
  };
  const exit = await run(
    Effect.gen(function* hop() {
      yield* connect(provider, "main", atMe);
      return yield* requestLive.handler({
        method: "GET",
        path: "/api/hop",
        service: "tasks",
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { body } = exit.value;
  assert.ok(typeof body === "object" && body !== null);
  assert.equal(Reflect.get(body, "email"), "[withheld]");
});

const takes = (path: string) =>
  Schema.is(Withheld)({ fields: ["value"], path });

test("a withhold path is path segments or * alone, never a dot segment", () => {
  for (const fine of [
    "/api/v4/projects/*/variables",
    "/v1/x:batchGet",
    "/a/b/",
  ]) {
    assert.equal(takes(fine), true, fine);
  }
  for (const refused of ["/a/./b", "/a/../b", "/v*", "a/b", "/", ""]) {
    assert.equal(takes(refused), false, refused);
  }
});

test("connect::request with a template and params sends the filled-in path to the service", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* templated() {
      yield* connect(provider, "main");
      return yield* requestLive.handler({
        method: "GET",
        params: { email: "someone@example.com" },
        path: "/api/sendAs/{email}",
        service: "tasks",
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status, 200);
  assert.deepEqual(exit.value.body, {
    body: null,
    method: "GET",
    path: "/api/sendAs/someone%40example.com",
    query: {},
  });
  assert.ok(
    provider.apiCalls.includes("GET /api/sendAs/someone%40example.com")
  );
});
