// A service's answer is read as JSON only where connect can trust its field names: on a runtime
// whose own check says it cannot, an answer with a field name holding a backslash is refused,
// through connect::request, rather than passed on with a field it could not tell for certain.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Option, Schema } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { services, storedAccount } from "../src/accounts.ts";
import {
  AnswerNamesTrusted,
  MOST_ANSWER_DEPTH,
  namesReadAsWritten,
  readAnswerJson,
} from "../src/answer-json.ts";
import { request } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

test("where field names cannot be trusted, an answer naming a field with a backslash is not read", () => {
  assert.deepEqual(readAnswerJson('{"a":{"b\\\\c":1}}', false), {
    unread: "untrusted",
  });
  assert.deepEqual(
    readAnswerJson('[{"ok":true,"list":[{"x\\\\":0}]}]', false),
    {
      unread: "untrusted",
    }
  );
  // Escapes in values say nothing about names.
  assert.deepEqual(readAnswerJson('{"path":"C:\\\\x\\t"}', false), {
    json: { path: "C:\\x\t" },
  });
  assert.deepEqual(readAnswerJson("not json", false), { unread: "not_json" });
});

test("where field names can be trusted, the same answer is read as it is", () => {
  assert.deepEqual(readAnswerJson('{"a":{"b\\\\c":1}}', true), {
    json: { a: { "b\\c": 1 } },
  });
});

test("connect::request refuses an answer whose names this runtime cannot vouch for, and passes one it can", async () => {
  const world = makeWorld({ caller: { worker: "connect" } });
  const live = serve(requestLive).pipe(Layer.provideMerge(world.layer));
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* odd() {
      yield* services.set(provider.service.id, provider.service);
      yield* connect(provider, "main", provider.service);
      return yield* call(request, {
        method: "GET",
        path: "/api/backslash-name",
        service: provider.service.id,
      });
    }).pipe(Effect.provide(live))
  );
  if (namesReadAsWritten()) {
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(exit.value.body, {
      "odd\\name": 1,
      password: "kept-back",
    });
  } else {
    assert.ok(Exit.isFailure(exit), "the answer was passed on");
    assert.match(String(exit), /cannot read with certainty/u);
  }
});

test("a renewal whose token answer this runtime cannot vouch for takes no token and keeps the sign-in", async () => {
  const world = makeWorld({ caller: { worker: "connect" } });
  const live = serve(requestLive).pipe(Layer.provideMerge(world.layer));
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* renew() {
      yield* services.set(provider.service.id, provider.service);
      yield* connect(provider, "main", provider.service);
      provider.tokenExtra = { "odd\\name": 1 };
      provider.expireAccessToken();
      const answer = yield* call(request, {
        method: "GET",
        path: "/api/me",
        service: provider.service.id,
      }).pipe(Effect.exit);
      const record = yield* storedAccount({
        account: "main",
        service: provider.service.id,
      });
      return { answer, record };
    }).pipe(Effect.provide(live))
  );
  provider.tokenExtra = {};
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, record } = exit.value;
  assert.ok(Option.isSome(record));
  if (namesReadAsWritten()) {
    assert.ok(Exit.isSuccess(answer), String(answer));
  } else {
    assert.ok(Exit.isFailure(answer), "a token was taken from the answer");
    assert.match(String(answer), /could not be read with certainty/u);
    assert.equal(record.value.status, "connected");
  }
});

/** A base64 request to the stand-in's backslash-named answer, its service withholding password. */
const asBytes = async (trusted: boolean) => {
  const world = makeWorld({ caller: { worker: "connect" } });
  const live = serve(requestLive).pipe(Layer.provideMerge(world.layer));
  // A field the service withholds: the bytes may only go back once it is blanked.
  const withholding = {
    ...provider.service,
    api: { ...provider.service.api, withhold: ["password"] },
  };
  return await Effect.runPromiseExit(
    Effect.gen(function* bytes() {
      yield* services.set(withholding.id, withholding);
      yield* connect(provider, "main", withholding);
      return yield* call(request, {
        answer: "base64",
        method: "GET",
        path: "/api/backslash-name",
        service: withholding.id,
      });
    }).pipe(
      Effect.provide(live),
      Effect.provideService(AnswerNamesTrusted, Option.some(trusted))
    )
  );
};

test("an answer asked for as base64 is refused before its bytes go back, wherever this runs", async () => {
  const refused = await asBytes(false);
  assert.ok(Exit.isFailure(refused), "the bytes were handed back");
  assert.match(String(refused), /ServiceUnavailable/u);
  assert.match(String(refused), /cannot read with certainty/u);
  assert.ok(!String(refused).includes("kept-back"));
  const read = await asBytes(true);
  assert.ok(Exit.isSuccess(read), String(read));
  assert.deepEqual(
    JSON.parse(Buffer.from(String(read.value.body), "base64").toString()),
    { "odd\\name": 1, password: "[withheld]" }
  );
});

test("a number too large for a double is read as null, and the answer stays JSON", () => {
  assert.deepEqual(
    readAnswerJson(
      '{"access_token":"SECRET","n":1e400,"m":-1e400,"l":[1e999]}'
    ),
    { json: { access_token: "SECRET", l: [null], m: null, n: null } }
  );
  // JSON has no literal for NaN, so no answer parses to one.
  assert.deepEqual(readAnswerJson('{"n":NaN}'), { unread: "not_json" });
});

/** Arrays nested `depth` deep, as JSON text. */
const nested = (depth: number) => `${"[".repeat(depth)}${"]".repeat(depth)}`;

test("an answer nested deeper than connect reads is refused, however deep, without exhausting the stack", () => {
  assert.ok("json" in readAnswerJson(nested(MOST_ANSWER_DEPTH)));
  for (const depth of [MOST_ANSWER_DEPTH + 2, 100_000]) {
    assert.deepEqual(readAnswerJson(nested(depth)), { unread: "untrusted" });
  }
});

/** connect::request against one of the stand-in's paths, for a service described as `described`. */
const asked = async (
  described: typeof provider.service,
  path: string,
  answer?: "base64"
) => {
  const world = makeWorld({ caller: { worker: "connect" } });
  const live = serve(requestLive).pipe(Layer.provideMerge(world.layer));
  return await Effect.runPromiseExit(
    Effect.gen(function* ask() {
      yield* services.set(described.id, described);
      yield* connect(provider, "main", described);
      const base = { method: "GET" as const, path, service: described.id };
      return yield* call(
        request,
        answer === undefined ? base : { ...base, answer }
      );
    }).pipe(Effect.provide(live))
  );
};

test("a field the service withholds is withheld beside a number too large for a double, as JSON and as bytes", async () => {
  const withholding = {
    ...provider.service,
    api: { ...provider.service.api, withhold: ["access_token"] },
  };
  const json = await asked(withholding, "/api/huge-number");
  assert.ok(Exit.isSuccess(json), String(json));
  assert.deepEqual(json.value.body, {
    access_token: "[withheld]",
    m: null,
    n: null,
  });
  const bytes = await asked(withholding, "/api/huge-number", "base64");
  assert.ok(Exit.isSuccess(bytes), String(bytes));
  const sent = Buffer.from(String(bytes.value.body), "base64").toString();
  assert.ok(!sent.includes("huge-secret"), sent);
  assert.deepEqual(JSON.parse(sent), {
    access_token: "[withheld]",
    m: null,
    n: null,
  });
});

test("a refusal in a 200 is judged beside a number too large for a double", async () => {
  const judged = {
    ...provider.service,
    api: {
      ...provider.service.api,
      failed: { equals: false, field: "ok" },
    },
  };
  const exit = await asked(judged, "/api/huge-refusal");
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status, 400);
});

test("a token after a byte order mark, or given twice with a decoy last, is withheld as JSON and as bytes", async () => {
  const withholding = {
    ...provider.service,
    api: { ...provider.service.api, withhold: ["access_token"] },
  };
  const paths = ["/api/bom", "/api/duplicate"];
  const [jsons, bytes] = await Promise.all([
    Promise.all(paths.map(async (path) => await asked(withholding, path))),
    Promise.all(
      paths.map(async (path) => await asked(withholding, path, "base64"))
    ),
  ]);
  for (const json of jsons) {
    assert.ok(Exit.isSuccess(json), String(json));
    assert.ok(!JSON.stringify(json.value).includes("secret"));
    assert.deepEqual(json.value.body, { access_token: "[withheld]", id: 1 });
  }
  for (const each of bytes) {
    assert.ok(Exit.isSuccess(each), String(each));
    const sent = Buffer.from(String(each.value.body), "base64").toString();
    assert.ok(!sent.includes("secret"), sent);
    assert.deepEqual(JSON.parse(sent), { access_token: "[withheld]", id: 1 });
  }
});

/** A service withholding access_token on every path, as gitlab, zendesk and others do. */
const everywhere = {
  ...provider.service,
  api: { ...provider.service.api, withhold: ["access_token"] },
};

const UNREAD =
  "an answer that could not be read, so nothing of it is passed on";

/** What connect hands back in place of an answer it could not read. */
const noteOf = Schema.decodeUnknownSync(
  Schema.Struct({ bytes: Schema.Int, note: Schema.String })
);

test("an answer meant as JSON or a page that is not JSON is replaced by a note, as text and as bytes", async () => {
  const paths = [
    "/api/truncated-json",
    "/api/truncated-text",
    "/api/truncated-bytes",
    "/api/error-page",
  ];
  const [texts, bytes] = await Promise.all([
    Promise.all(paths.map(async (path) => await asked(everywhere, path))),
    Promise.all(
      paths.map(async (path) => await asked(everywhere, path, "base64"))
    ),
  ]);
  for (const [index, text] of texts.entries()) {
    assert.ok(Exit.isSuccess(text), String(text));
    assert.ok(!JSON.stringify(text.value).includes("secret"), paths[index]);
    assert.equal(noteOf(text.value.body).note, UNREAD);
  }
  for (const each of bytes) {
    assert.ok(Exit.isSuccess(each), String(each));
    const sent = Buffer.from(String(each.value.body), "base64").toString();
    assert.ok(!sent.includes("secret"), sent);
    assert.equal(noteOf(JSON.parse(sent)).note, UNREAD);
  }
  // The service's status and content type still say what it answered.
  const page = texts.at(-1);
  assert.ok(page !== undefined && Exit.isSuccess(page));
  assert.equal(page.value.status, 502);
  assert.match(page.value.content_type ?? "", /text\/html/u);
});

test("JSON labelled as text is read as JSON and withheld", async () => {
  const exit = await asked(everywhere, "/api/json-as-text");
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.body, { access_token: "[withheld]", id: 1 });
});

test("a job's log, a zip and an empty body pass as they are where a field is withheld", async () => {
  const [log, archive, empty, emptyBytes] = await Promise.all([
    asked(everywhere, "/api/job-log"),
    asked(everywhere, "/api/archive", "base64"),
    asked(everywhere, "/api/empty"),
    asked(everywhere, "/api/empty", "base64"),
  ]);
  assert.ok(Exit.isSuccess(log), String(log));
  assert.equal(
    log.value.body,
    "Running job 7\nexport access_token=$CI_JOB_TOKEN\nJob succeeded\n"
  );
  assert.ok(Exit.isSuccess(archive), String(archive));
  assert.equal(
    archive.value.body,
    Buffer.from([
      0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0xff, 0xfe,
      0x00,
    ]).toString("base64")
  );
  assert.ok(Exit.isSuccess(empty), String(empty));
  assert.equal(empty.value.body, null);
  assert.ok(Exit.isSuccess(emptyBytes), String(emptyBytes));
  assert.equal(emptyBytes.value.body, "");
});
