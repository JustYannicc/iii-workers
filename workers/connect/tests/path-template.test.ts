// A request path given as a template and params: connect sends the filled-in path, and what it
// records of the request (every span the tracer is given, and a failure's reason) names the
// template, never a value. A plain path, without params, is sent as it always was, and its span
// records the method and status alone.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Redacted, Tracer } from "effect";
import { FetchHttpClient } from "effect/http";
import { test } from "vitest";

import { send } from "../src/api.ts";
import type { ApiRequest } from "../src/api.ts";
import { suites } from "../src/kit.ts";
import { fillPath } from "../src/path-template.ts";
import { knowService, sayingOf } from "../src/said.ts";
import { defaults, settings } from "../src/settings.ts";

const ADDRESS = "someone@example.com";
const ENCODED = encodeURIComponent(ADDRESS);
const TEMPLATE = "/gmail/v1/users/me/settings/sendAs/{email}";
const FILLED = `/gmail/v1/users/me/settings/sendAs/${ENCODED}`;

const service = suites.google({
  base_url: "https://example.com",
  id: "gmail",
  name: "Gmail",
  scopes: [],
});
// The registry holds it, as connect's would once it registered.
knowService(service);

interface Sent {
  /** Every span name and attribute the tracer was given, and how each span ended. */
  readonly traced: string[];
  /** The URLs fetch was asked for. */
  readonly urls: string[];
  readonly exit: Exit.Exit<unknown, unknown>;
}

/** Send one request through connect's `send`, with a tracer that records everything it is given. */
const sendOne = async (
  request: ApiRequest,
  answer: () => Promise<Response>
): Promise<Sent> => {
  const traced: string[] = [];
  const urls: string[] = [];
  const tracer = Tracer.make({
    span: (options) => {
      traced.push(`span ${options.name} (${options.kind})`);
      const span = new Tracer.NativeSpan(options);
      const set = span.attribute.bind(span);
      span.attribute = (key, value) => {
        traced.push(`${key}=${String(value)}`);
        set(key, value);
      };
      const end = span.end.bind(span);
      span.end = (time, exit) => {
        traced.push(`end ${String(exit)}`);
        end(time, exit);
      };
      return span;
    },
  });
  const fetch = async (url: string | URL | Request) => {
    urls.push(String(url instanceof Request ? url.url : url));
    return await answer();
  };
  const client = FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))
  );
  const exit = await Effect.runPromiseExit(
    send(service, Redacted.make("a-token-long-enough"), request).pipe(
      Effect.withTracer(tracer),
      Effect.provide(Layer.merge(client, settings.of(defaults)))
    )
  );
  return { exit, traced, urls };
};

const answered = async (): Promise<Response> => {
  await Promise.resolve();
  return Response.json({ sendAsEmail: "the answer" });
};
const unreachable = async (): Promise<Response> => {
  await Promise.resolve();
  throw new TypeError("fetch failed");
};

const templated: ApiRequest = {
  method: "GET",
  params: { email: ADDRESS },
  path: TEMPLATE,
  query: { fields: "sendAsEmail" },
};
const plain: ApiRequest = {
  method: "GET",
  path: FILLED,
  query: { fields: "sendAsEmail" },
};

const holds = (texts: readonly string[], value: string) =>
  texts.some((each) => each.includes(value));

test("a templated request sends the filled-in path and records only the template", async () => {
  const sent = await sendOne(templated, answered);
  assert.ok(Exit.isSuccess(sent.exit), String(sent.exit));
  assert.deepEqual(sent.urls, [
    `https://example.com${FILLED}?fields=sendAsEmail`,
  ]);
  const text = sent.traced.join("\n");
  assert.equal(holds(sent.traced, "someone"), false, text);
  assert.equal(holds(sent.traced, ENCODED), false, text);
  assert.ok(text.includes(`span GET ${TEMPLATE} (client)`), text);
  assert.ok(text.includes(`url.template=${TEMPLATE}`), text);
  assert.ok(text.includes(`url.path=${TEMPLATE}`), text);
  assert.ok(
    text.includes(`url.full=https://example.com${TEMPLATE}?fields=REDACTED`),
    text
  );
  assert.ok(text.includes("http.response.status_code=200"), text);
  assert.ok(text.includes("server.address=example.com"), text);
});

test("a plain path, without params, is sent as before, and no span records its address, path or query", async () => {
  const sent = await sendOne(plain, answered);
  const before = await sendOne(templated, answered);
  assert.ok(Exit.isSuccess(sent.exit) && Exit.isSuccess(before.exit));
  // The same URL goes out and the same answer comes back either way.
  assert.deepEqual(sent.urls, before.urls);
  assert.deepEqual(sent.exit.value, before.exit.value);
  const text = sent.traced.join("\n");
  assert.ok(text.includes("span GET (client)"), text);
  assert.equal(holds(sent.traced, ENCODED), false, text);
  assert.equal(holds(sent.traced, "example.com"), false, text);
  for (const attribute of [
    "url.path=",
    "url.full=",
    "url.query=",
    "server.address=",
  ]) {
    assert.equal(text.includes(attribute), false, text);
  }
});

test("a templated request that fails keeps the value out of its failure and its spans", async () => {
  const sent = await sendOne(templated, unreachable);
  assert.ok(Exit.isFailure(sent.exit));
  const failure = String(sent.exit.cause);
  assert.ok(failure.includes("ServiceUnavailable"), failure);
  assert.ok(
    failure.includes("Gmail did not answer: it could not be reached"),
    failure
  );
  assert.equal(failure.includes("example.com"), false, failure);
  assert.equal(failure.includes(TEMPLATE), false, failure);
  assert.equal(failure.includes("someone"), false, failure);
  assert.equal(failure.includes(ENCODED), false, failure);
  assert.equal(holds(sent.traced, "someone"), false, sent.traced.join("\n"));
  // A plain request's failure names no path either, nor an origin: the service and the kind of
  // failure only.
  const control = await sendOne(plain, unreachable);
  assert.ok(Exit.isFailure(control.exit));
  const plainFailure = String(control.exit.cause);
  assert.equal(plainFailure.includes(ENCODED), false, plainFailure);
  assert.ok(
    plainFailure.includes("Gmail did not answer: it could not be reached"),
    plainFailure
  );
  assert.equal(plainFailure.includes("example.com"), false, plainFailure);
});

test("a placeholder without a param, a param without a placeholder, a stray brace and a dot segment are refused, naming the service and the template only", async () => {
  const requests = [
    { ...templated, params: {} },
    { ...templated, params: { email: ADDRESS, other: "x" } },
    { ...templated, params: { email: ADDRESS }, path: `${TEMPLATE}/{` },
    { ...templated, params: { email: ".." } },
    { ...templated, params: { email: "%2e%2E" } },
  ];
  const all = await Promise.all(
    requests.map(async (request) => await sendOne(request, answered))
  );
  for (const [at, sent] of all.entries()) {
    assert.ok(Exit.isFailure(sent.exit), JSON.stringify(requests[at]));
    const failure = String(sent.exit.cause);
    assert.ok(failure.includes("RequestRefused"), failure);
    assert.ok(failure.includes("Gmail: "), failure);
    assert.equal(failure.includes("someone"), false, failure);
    assert.deepEqual(sent.urls, [], "nothing was sent");
  }
});

test("a filled-in path keeps every check a plain path has", async () => {
  const all = await Promise.all(
    [
      { path: "{raw*}", raw: "elsewhere.example.com/x" },
      { path: "/{raw*}", raw: "/elsewhere.example.com/x" },
      { path: "/{raw*}", raw: "a/../../b" },
      { path: "/{raw*}", raw: "a/%2E/b" },
    ].map(
      async ({ path, raw }) =>
        await sendOne({ method: "GET", params: { raw }, path }, answered)
    )
  );
  for (const sent of all) {
    assert.ok(Exit.isFailure(sent.exit));
    assert.ok(String(sent.exit.cause).includes("RequestRefused"));
    assert.deepEqual(sent.urls, []);
  }
});

test("fillPath encodes {name} as one segment and {name*} segment by segment, and refuses what names no segment", () => {
  assert.deepEqual(fillPath("/files/{path}/raw", { path: "dir/a b.txt" }), {
    ok: true,
    path: "/files/dir%2Fa%20b.txt/raw",
  });
  assert.deepEqual(
    fillPath("/jobs/1/artifacts/{path*}", { path: "out/a b?.txt" }),
    { ok: true, path: "/jobs/1/artifacts/out/a%20b%3F.txt" }
  );
  assert.deepEqual(fillPath("/a/{x}/{x}", { x: "1" }), {
    ok: true,
    path: "/a/1/1",
  });
  for (const value of ["", ".", "..", "%2e", "%2E%2e"]) {
    assert.equal(fillPath("/a/{x}", { x: value }).ok, false, value);
  }
  for (const value of ["a//b", "/a", "a/", "a/./b", "a/../b", "a/%2e%2e/b"]) {
    assert.equal(fillPath("/a/{x*}", { x: value }).ok, false, value);
  }
  assert.equal(fillPath("/a/{1x}", { "1x": "y" }).ok, false);
  assert.equal(fillPath("/{+x}", { x: "y" }).ok, false);
});

const RAW_TEMPLATE = "/api/v4/{+raw}";
const CONTROL_REFUSED = "path-template.control-character";
/** The phrase a template is refused with, or undefined when it is filled in. */
const refusedAs = (
  template: string,
  params: Readonly<Record<string, string>>
) => {
  const filled = fillPath(template, params);
  return filled.ok ? undefined : sayingOf(filled.said).id;
};

/** Every character refused, as a caller may write it: C0, DEL, C1, U+2028 and U+2029. */
const CONTROLS = [
  ...Array.from({ length: 0x20 }, (_, code) => code),
  ...Array.from({ length: 0x21 }, (_, at) => 0x7f + at),
  0x20_28,
  0x20_29,
].map((code) => String.fromCodePoint(code));

test("a {name} with a control character is refused, as it is or percent-encoded", () => {
  for (const character of CONTROLS) {
    for (const written of [character, encodeURIComponent(character)]) {
      assert.equal(
        refusedAs("/a/{x}", { x: `42${written}b` }),
        CONTROL_REFUSED,
        JSON.stringify(written)
      );
    }
  }
});

test("a {name*} with a control character in any segment is refused, as it is or percent-encoded", () => {
  for (const character of CONTROLS) {
    for (const written of [character, encodeURIComponent(character)]) {
      assert.equal(
        refusedAs("/a/{x*}", { x: `out/a${written}/b.txt` }),
        CONTROL_REFUSED,
        JSON.stringify(written)
      );
    }
  }
});

test("a {+raw} with a control character is refused, as it is or encoded once or twice", () => {
  for (const character of CONTROLS) {
    const once = encodeURIComponent(character);
    for (const written of [character, once, encodeURIComponent(once)]) {
      assert.equal(
        refusedAs(RAW_TEMPLATE, { raw: `projects/42${written}b/wikis` }),
        CONTROL_REFUSED,
        JSON.stringify(written)
      );
    }
  }
});

test("a project's id with a second line in it is refused in every form, and the failure does not repeat it", async () => {
  const id = "42%0Ateam%2Fengine";
  const requests: ApiRequest[] = [
    { method: "GET", params: { id }, path: "/projects/{id}" },
    { method: "GET", params: { id }, path: "/projects/{id*}" },
    { method: "GET", params: { id }, path: "/projects/{+id}" },
    {
      method: "GET",
      params: { id: "42\nteam/engine" },
      path: "/projects/{id}",
    },
  ];
  const all = await Promise.all(
    requests.map(async (request) => await sendOne(request, answered))
  );
  for (const sent of all) {
    assert.ok(Exit.isFailure(sent.exit));
    const failure = String(sent.exit.cause);
    assert.match(failure, /Gmail: .*holds a control character/u);
    assert.doesNotMatch(failure, /team|engine|42/u);
    assert.deepEqual(sent.urls, [], "nothing was sent");
  }
});

test("a control character is found beside a stray %, and in bytes that are no UTF-8", () => {
  for (const value of ["50%%0A", "%zz%0a", "%C0%8A", "%E0%80%8A", "%FF%0D"]) {
    assert.equal(refusedAs("/a/{x}", { x: value }), CONTROL_REFUSED, value);
  }
  // A raw path goes out as it is: a byte of Latin-1, and an encoded digit, which a second decoding
  // puts together.
  for (const raw of ["a/%85", "a/%C3%A9%85", "a/%25%30A", "a/%FF%250A"]) {
    assert.equal(refusedAs(RAW_TEMPLATE, { raw }), CONTROL_REFUSED, raw);
  }
});

test("an ordinary name with a % before 00 to 1F is refused too, and the failure says what to do", () => {
  for (const x of ["90%10", "Rabatt 50%15", "100%00"]) {
    assert.equal(refusedAs("/a/{x}", { x }), CONTROL_REFUSED, x);
    assert.equal(refusedAs("/a/{x*}", { x }), CONTROL_REFUSED, x);
  }
  const filled = fillPath("/a/{x}", { x: "Rabatt 50%15" });
  assert.ok(!filled.ok);
  assert.match(filled.reason, /90%10.*use the item's id, or rename it there/u);
  assert.doesNotMatch(filled.reason, /Rabatt/u);
});

test("a long value of bytes that are no UTF-8 is looked at without an exception per byte", () => {
  const bytes = "%FF".repeat(200_000);
  const thrown: string[] = [];
  const { decodeURIComponent: real } = globalThis;
  globalThis.decodeURIComponent = (encoded) => {
    try {
      return real(encoded);
    } catch (error) {
      thrown.push(String(error));
      throw error;
    }
  };
  try {
    assert.equal(refusedAs("/a/{x}", { x: bytes }), undefined);
    assert.equal(refusedAs(RAW_TEMPLATE, { raw: `a/${bytes}` }), undefined);
    assert.equal(
      refusedAs(RAW_TEMPLATE, { raw: `a/${bytes}%0A` }),
      CONTROL_REFUSED
    );
  } finally {
    globalThis.decodeURIComponent = real;
  }
  // Only the look for a segment that names nothing decodes, a segment at a time.
  assert.ok(thrown.length <= 10, String(thrown.length));
});

test("names in any script, emoji, spaces and a literal % pass as before", () => {
  const names = [
    "Q3 plan (final).md",
    "Überblick é à",
    "日本語のファイル",
    "ملف",
    "👩‍👩‍👧 family",
    "non\u00A0breaking",
    "100%",
    "100% sure",
    "%C3%80 %E2%80%A6",
    "90%80",
    "20%80 split",
    "80%20 rule",
    "feature 50%95",
  ];
  for (const name of names) {
    assert.deepEqual(fillPath("/a/{x}", { x: name }), {
      ok: true,
      path: `/a/${encodeURIComponent(name)}`,
    });
    assert.deepEqual(fillPath("/a/{x*}", { x: `dir/${name}` }), {
      ok: true,
      path: `/a/dir/${encodeURIComponent(name)}`,
    });
    const raw = encodeURIComponent(name);
    assert.deepEqual(fillPath(RAW_TEMPLATE, { raw }), {
      ok: true,
      path: `/api/v4/${raw}`,
    });
  }
});
const RAW_VALUE =
  "projects/group%2Fproject/repository/files/lib%2Fclass%2Erb/raw";

test("{+raw} puts a path the caller encoded in as it is, byte for byte", () => {
  for (const raw of [
    "projects/group%2Fproject/wikis",
    RAW_VALUE,
    "projects/1/repository/tags/v1.0~rc+2",
    "a-b._~!$&'()*+,;=:@c",
  ]) {
    assert.deepEqual(fillPath(RAW_TEMPLATE, { raw }), {
      ok: true,
      path: `/api/v4/${raw}`,
    });
  }
});

test("{+raw} holds only a path's characters: ?, #, a space, a bare % and the rest are refused", () => {
  for (const raw of [
    "projects?x=1",
    "projects#top",
    "projects/a b",
    "projects/50%",
    "projects/%zz",
    'projects/"x"',
    "projects/<x>",
    "projects/\\x",
    "projects/é",
  ]) {
    assert.equal(fillPath(RAW_TEMPLATE, { raw }).ok, false, raw);
  }
});

test("{+raw} has no segment that is empty or a dot segment, once or twice decoded", () => {
  for (const raw of [
    "",
    "a//b",
    "a/",
    "/a",
    "a/./b",
    "a/../b",
    "a/%2e/b",
    "a/%2E%2e/b",
    "a/%252e%252E/b",
    "%252e",
  ]) {
    assert.equal(fillPath(RAW_TEMPLATE, { raw }).ok, false, raw);
  }
});

test("{+raw} comes only after a fixed prefix, once, and never as the whole path", () => {
  const misplaced: [string, Record<string, string>][] = [
    ["{+raw}", { raw: "a" }],
    ["/{+raw}", { raw: "a" }],
    ["/api{+raw}", { raw: "a" }],
    ["/api/{x}/{+raw}", { raw: "a", x: "b" }],
    ["/api/v4/{+raw}/{+other}", { other: "b", raw: "a" }],
    ["/api/v4/{+raw*}", { raw: "a" }],
    ["/./{+raw}", { raw: "a" }],
    ["/../{+raw}", { raw: "a" }],
    ["/%2e/{+raw}", { raw: "a" }],
    ["/api/v4/../../{+raw}", { raw: "a" }],
    ["/x?/{+raw}", { raw: "a" }],
    ["/x#/{+raw}", { raw: "a" }],
    ["/x\\/{+raw}", { raw: "a" }],
  ];
  for (const [template, params] of misplaced) {
    assert.equal(fillPath(template, params).ok, false, template);
  }
  assert.equal(fillPath("/api/v4/{+raw}", { raw: "a" }).ok, true);
});

test("a {+raw} request goes out byte for byte, its URL checked, and connect records <raw path>, never the value", async () => {
  const request: ApiRequest = {
    method: "GET",
    params: { raw: RAW_VALUE },
    path: RAW_TEMPLATE,
  };
  const sent = await sendOne(request, answered);
  assert.ok(Exit.isSuccess(sent.exit), String(sent.exit));
  assert.deepEqual(sent.urls, [`https://example.com/api/v4/${RAW_VALUE}`]);
  const text = sent.traced.join("\n");
  assert.ok(text.includes("url.template=/api/v4/<raw path>"), text);
  assert.ok(text.includes("url.path=/api/v4/<raw path>"), text);
  for (const part of ["group", "class", "lib%2F"]) {
    assert.equal(text.includes(part), false, `${part} in ${text}`);
  }
  const failed = await sendOne(request, unreachable);
  assert.ok(Exit.isFailure(failed.exit));
  const failure = String(failed.exit.cause);
  assert.ok(
    failure.includes("did not answer: it could not be reached"),
    failure
  );
  assert.equal(failure.includes("example.com"), false, failure);
  assert.equal(failure.includes("/api/v4"), false, failure);
  assert.equal(failure.includes("group"), false, failure);
  const refused = await sendOne(
    { ...request, params: { raw: "group%2Fproject/a b" } },
    answered
  );
  assert.ok(Exit.isFailure(refused.exit));
  const reason = String(refused.exit.cause);
  assert.ok(reason.includes("RequestRefused"), reason);
  assert.ok(reason.includes("<raw path>"), reason);
  assert.equal(reason.includes("group"), false, reason);
  assert.deepEqual(refused.urls, []);
});
