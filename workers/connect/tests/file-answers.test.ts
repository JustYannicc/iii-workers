// Files, by the paths a description names in api.files: they come down byte for byte, and no other
// path does, whatever a request says of itself.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { isString } from "effect/Predicate";
import { serve } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import type { request, Service } from "../src/contracts.ts";
import { answersFile } from "../src/file-answers.ts";
import { requestLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { defineService } from "../src/kit.ts";
import { whyNot } from "../src/services.ts";
import { settings } from "../src/settings.ts";
import { makeWorld } from "./harness.ts";
import { PLEX } from "./listed-world.ts";

const TOKEN = "made-up-token-of-one";
const API = "https://api.example.com";
const described: Service = {
  api: {
    base_url: API,
    files: [
      { method: "GET", path: "/v1/boxes/{box}/file" },
      { method: "GET", path: "/v1/boxes/{box}/parts/{part*}" },
      { method: "GET", path: "/v1/latest.{format}" },
      { method: "GET", path: "/v1/teams/{team}/logo", slashes: ["team"] },
    ],
    withhold: [
      "access_token",
      { fields: ["value"], path: "/v1/boxes/*/variables" },
    ],
  },
  auth: { in: "header", name: "Authorization", type: "api_key" },
  id: "boxes",
  name: "Boxes",
};
const FILE = { params: { box: "7" }, path: "/v1/boxes/{box}/file" };

/** The description with this file alone, and whatever else of its API. */
const naming = (
  path: string,
  api: Partial<Service["api"]> = {},
  slashes: readonly string[] = []
): Service => ({
  ...described,
  api: { ...described.api, ...api, files: [{ method: "GET", path, slashes }] },
});

type Asked = Omit<typeof request.input.Type, "method" | "service"> & {
  readonly method?: "GET" | "POST";
};
/** What the service answers: by a path's address, or one for every path. */
type Answers = (url: URL) => Response;

/** One request through connect itself, with only the network standing in. */
const asked = async (input: Asked, answers: Answers, service = described) => {
  const went: string[] = [];
  const world = makeWorld({ caller: { worker: "connect" } });
  const answer = await Effect.runPromise(
    Effect.gen(function* ask() {
      yield* services.set(service.id, service);
      yield* linkNewKeyLive.handler({ key: TOKEN, service: service.id });
      return yield* requestLive
        .handler({
          answer: "base64",
          method: "GET",
          service: service.id,
          ...input,
        })
        .pipe(Effect.result);
    }).pipe(
      Effect.provide(world.layer),
      Effect.provideService(FetchHttpClient.Fetch, async (at, init) => {
        await Promise.resolve();
        const sent = new Request(at, init);
        went.push(sent.url);
        return answers(new URL(sent.url));
      })
    )
  );
  return { answer, went };
};
const bodyOf = async (input: Asked, answers: Answers, service?: Service) => {
  const { answer } = await asked(input, answers, service);
  assert.ok(answer._tag === "Success", String(answer));
  assert.ok(isString(answer.success.body));
  return Buffer.from(answer.success.body, "base64");
};
const textOf = async (input: Asked, answers: Answers, service?: Service) => {
  const body = await bodyOf(input, answers, service);
  return body.toString("utf-8");
};
const giving =
  (bytes: string | Uint8Array<ArrayBuffer>, type: string, status = 200) =>
  () =>
    new Response(bytes, { headers: { "content-type": type }, status });

const FILES = [
  ["a page", "<!doctype html>\n<p>12 % covered</p>\n", "text/html"],
  ["lines of JSON", '{"a":1}\n{"a":2}\n', "application/x-ndjson"],
  ["TOML", '[package]\nname = "engine"\n', "text/plain"],
  ["CSS", "[hidden] { display: none }\n", "text/css"],
  ["a version", "1.10\n", "text/plain"],
  ["a big number", '{ "id": 9007199254740993 }', "application/json"],
  [
    "JSON with a field withheld elsewhere",
    '{\n  "access_token": "of-a-test",\n  "a": 1\n}\n',
    "application/json",
  ],
  ["a field given twice", '{"a":1,"a":2,"\\u0061":3}', "application/json"],
  ["JSON cut short", '{"a": [1, 2', "application/json"],
  ["a byte order mark", "\uFEFFa,b\n1,2\n", "text/csv"],
  ["nothing", "", "text/plain"],
] as const;

for (const [what, file, type] of FILES) {
  test(`${what} comes down as it is from a path the description names`, async () => {
    assert.equal(await textOf(FILE, giving(file, type)), file);
  });
}

test("bytes that are no text come down as they are, also from a path of several segments", async () => {
  const bytes = Uint8Array.from([0x5b, 0x00, 0xff, 0xfe, 0x80]);
  for (const input of [
    {
      params: { box: "a", part: "x/y z.bin" },
      path: "/v1/boxes/{box}/parts/{part*}",
    },
    { params: { format: "zip" }, path: "/v1/latest.{format}" },
    { params: { team: "a/b" }, path: "/v1/teams/{team}/logo" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    const body = await bodyOf(input, giving(bytes, "application/octet-stream"));
    assert.deepEqual(body, Buffer.from(bytes), input.path);
  }
});

const SECRET = '{ "access_token": "of-a-test", "value": 1.10 }';
const READ = '{"access_token":"[withheld]","value":1.1}';
const NOT_FILES: readonly (readonly [string, Asked])[] = [
  ["another path", { path: "/v1/boxes/7" }],
  ["a named path written out", { path: "/v1/boxes/7/file" }],
  [
    "the same path by another template",
    { params: { id: "7" }, path: "/v1/boxes/{id}/file" },
  ],
  ["a raw path", { params: { raw: "boxes/7/file" }, path: "/v1/{+raw}" }],
  ["dot segments", { path: "/v1/boxes/7/x/../file" }],
  ["an encoded slash", { path: "/v1/boxes/7%2Ffile" }],
  ["a value that leads out", { ...FILE, params: { box: "7/../8" } }],
  [
    "a value that leads out, encoded",
    { ...FILE, params: { box: "7%2F..%2F8" } },
  ],
  [
    "a value that leads out, backwards",
    { ...FILE, params: { box: "7\\..\\8" } },
  ],
  ["a value with a slash", { ...FILE, params: { box: "7/8" } }],
  ["a value with a slash, encoded", { ...FILE, params: { box: "7%2F8" } }],
  [
    "a value with a slash, encoded twice",
    { ...FILE, params: { box: "7%252f8" } },
  ],
  [
    "a value with a slash beside a stray %",
    { ...FILE, params: { box: "7%2F8%" } },
  ],
  ["a value with a backslash", { ...FILE, params: { box: "7\\8" } }],
  ...["../8", "a/..", "a/..;x/8", "a//b", "a/%2e%2E/8", "a/%252e%252e/8"].map(
    (team) =>
      [
        `${team}, where a slash may be`,
        { params: { team }, path: "/v1/teams/{team}/logo" },
      ] as const
  ),
  ...["a/..;x/8", "a/%252e%252e/8"].map(
    (part) =>
      [
        `${part}, among several segments`,
        { params: { box: "7", part }, path: "/v1/boxes/{box}/parts/{part*}" },
      ] as const
  ),
  ["another method", { ...FILE, method: "POST" }],
  [
    "something said of itself",
    { path: "/v1/boxes/7", query: { answer: "file" } },
  ],
];
for (const [what, input] of NOT_FILES) {
  test(`${what} is read as every answer is`, async () => {
    assert.equal(await textOf(input, giving(SECRET, "application/json")), READ);
  });
}

const BOX = { params: { box: "7/parts" }, path: "/v1/boxes/{box}" };

test("a value with a slash is a part of the name only where the description says so", async () => {
  const answers = giving(SECRET, "application/json");
  for (const box of ["7/parts", "7/parts/KEY", "7%2Fparts"]) {
    const input = { ...BOX, params: { box } };
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    const unmarked = await textOf(input, answers, naming(BOX.path));
    assert.equal(unmarked, READ, box);
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    const marked = await textOf(input, answers, naming(BOX.path, {}, ["box"]));
    assert.equal(marked, SECRET, box);
  }
});

test("a failure that connect cannot read is no file", async () => {
  const deep = `{"ok":false,"a":${"[".repeat(600)}${"]".repeat(600)}}`;
  const failing = naming(FILE.path, { failed: { equals: false, field: "ok" } });
  const answers = giving(deep, "application/json");
  const { answer } = await asked(FILE, answers, failing);
  assert.ok(answer._tag === "Failure", String(answer));
  assert.equal(answer.failure._tag, "ServiceUnavailable");
  assert.equal(await textOf(FILE, answers), deep);
});

test("a file that reads as the service's failure is one", async () => {
  const failing = naming(FILE.path, { failed: { equals: false, field: "ok" } });
  const { answer } = await asked(
    FILE,
    giving('{ "ok": false }', "application/json"),
    failing
  );
  assert.ok(answer._tag === "Success");
  assert.equal(answer.success.status, 400);
});

test("a file asked for as an answer to read is read", async () => {
  const { answer } = await asked(
    { ...FILE, answer: "json" },
    giving(SECRET, "application/json")
  );
  assert.ok(answer._tag === "Success");
  assert.deepEqual(answer.success.body, {
    access_token: "[withheld]",
    value: 1.1,
  });
});

test("where a field is withheld nothing changes: a page is not passed on, a value is blanked", async () => {
  const at = { params: { box: "7" }, path: "/v1/boxes/{box}/variables" };
  const page = await bodyOf(at, giving("<p>x</p>", "text/html"));
  assert.match(page.toString(), /could not be read/u);
  const value = await bodyOf(at, giving(SECRET, "application/json"));
  assert.equal(
    value.toString(),
    '{"access_token":"[withheld]","value":"[withheld]"}'
  );
});

test("a refusal is no file: its status stays, and it is read as every answer is", async () => {
  for (const status of [400, 404, 500]) {
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    const { answer } = await asked(
      FILE,
      giving(SECRET, "application/json", status)
    );
    assert.ok(answer._tag === "Success");
    assert.equal(answer.success.status, status);
    assert.equal(
      Buffer.from(String(answer.success.body), "base64").toString(),
      READ
    );
  }
});

/** Sends the file's path on to `location`, and answers there. */
const movedTo =
  (location: string): Answers =>
  (url) =>
    url.pathname === "/v1/boxes/7/file" && url.origin === API
      ? new Response(null, { headers: { location }, status: 302 })
      : giving(SECRET, "application/json")();

const from = async (location: string) => await textOf(FILE, movedTo(location));

test("a file comes from a store, and from another place of the service only where that is a file's too", async () => {
  assert.equal(await from("https://store.example.net/kept/1"), SECRET);
  assert.equal(await from("/v1/boxes/42/file"), SECRET);
  assert.equal(
    await from("/v1/boxes/42/variables"),
    READ.replace("1.1", '"[withheld]"')
  );
  assert.equal(await from("/v1/me"), READ);
});

test("the account's own credential is blanked in a file too, and the answer says so", async () => {
  const [held, plain, read] = await Promise.all([
    asked(FILE, giving(`<p>${TOKEN}</p>`, "text/html")),
    asked(FILE, giving("<p>x</p>", "text/html")),
    asked({ path: "/v1/boxes/7" }, giving(`x ${TOKEN}`, "text/plain")),
  ]);
  assert.ok(held.answer._tag === "Success");
  assert.equal(
    Buffer.from(String(held.answer.success.body), "base64").toString(),
    "<p>[withheld]</p>"
  );
  assert.equal(held.answer.success.blanked, true);
  // Said of any bytes, a file's or not.
  assert.ok(read.answer._tag === "Success");
  assert.equal(read.answer.success.blanked, true);
  assert.ok(plain.answer._tag === "Success");
  assert.equal("blanked" in plain.answer.success, false);
});

/** Whether an answer says that something in it was changed. */
const isBlanked = async (input: Asked, answers: Answers) => {
  const { answer } = await asked(input, answers);
  assert.ok(answer._tag === "Success", String(answer));
  return "blanked" in answer.success;
};

test("bytes say that they were changed exactly when they are not those that came", async () => {
  const elsewhere = { path: "/v1/boxes/7" };
  const cases = [
    ["JSON written anew", elsewhere, '{ "a": 1.10 }', "text/plain", 200, true],
    ["a field withheld", elsewhere, SECRET, "application/json", 200, true],
    ["a note for a page", elsewhere, "<p>x</p>", "text/html", 200, true],
    ["a note for TOML", elsewhere, "[a]\nb = 1\n", "text/plain", 200, true],
    ["a refusal", FILE, SECRET, "application/json", 404, true],
    ["words", elsewhere, "words\n", "text/plain", 200, false],
    ["JSON as it is written", elsewhere, '{"a":1}', "text/plain", 200, false],
    ["nothing", elsewhere, "", "text/plain", 200, false],
    ["a named file", FILE, SECRET, "application/json", 200, false],
    ["the word itself", FILE, "[withheld]", "text/plain", 200, false],
  ] as const;
  for (const [what, input, body, type, status, changed] of cases) {
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    const said = await isBlanked(input, giving(body, type, status));
    assert.equal(said, changed, what);
    // An answer to read never says it.
    const toRead = { ...input, answer: "json" } as const;
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    assert.equal(await isBlanked(toRead, giving(body, type, status)), false);
  }
});

test("a file that a redirect within the service changed says so", async () => {
  assert.equal(await isBlanked(FILE, movedTo("/v1/me")), true);
  assert.equal(await isBlanked(FILE, movedTo("/v1/boxes/42/file")), false);
});

test("the kit's download says so too, and nothing where nothing was blanked", async () => {
  const kit = defineService(described);
  const world = makeWorld({ caller: { worker: "connect" } });
  const read = (box: string) =>
    kit.download({ ...FILE, method: "GET", params: { box } });
  const [held, plain] = await Effect.runPromise(
    Effect.gen(function* download() {
      yield* services.set(described.id, described);
      yield* linkNewKeyLive.handler({ key: TOKEN, service: described.id });
      return [yield* read("held"), yield* read("plain")] as const;
    }).pipe(
      Effect.provide(serve(requestLive).pipe(Layer.provideMerge(world.layer))),
      Effect.provideService(FetchHttpClient.Fetch, async (at, init) => {
        await Promise.resolve();
        const { url } = new Request(at, init);
        return new Response(url.includes("held") ? `a ${TOKEN}` : "a b", {
          headers: { "content-type": "text/css" },
        });
      })
    )
  );
  assert.equal(held.blanked, true);
  assert.equal(Buffer.from(held.base64, "base64").toString(), "a [withheld]");
  assert.equal("blanked" in plain, false);
});

const URL_OF_FILE = new URL("/v1/boxes/7/file", API);
const PLAIN = {
  ended: URL_OF_FILE,
  isPlain: true,
  sent: URL_OF_FILE,
  status: 200,
  untrusted: false,
};
const DOWNLOAD = { ...FILE, answer: "base64", method: "GET" } as const;

test("only a plain download of the service's own is a file", () => {
  assert.equal(answersFile(described, DOWNLOAD, PLAIN), true);
  const others = [
    ["an answer to read", { ...DOWNLOAD, answer: "json" }],
    ["one that does not say", { ...FILE, method: "GET" }],
    ["another method", { ...DOWNLOAD, method: "POST" }],
    ["a media origin", { ...DOWNLOAD, media: { origin: API } }],
    ["connect's own address", { ...DOWNLOAD, url: `${API}/me` }],
    ["a signed origin", { ...DOWNLOAD, sign: { origin: "mcp" } }],
    ["no params", { answer: "base64", method: "GET", path: FILE.path }],
  ] as const;
  for (const [what, asks] of others) {
    assert.equal(answersFile(described, asks, PLAIN), false, what);
  }
  // A person's input was filled in, which the answer could repeat.
  const filled = { ...PLAIN, isPlain: false };
  assert.equal(answersFile(described, DOWNLOAD, filled), false);
  const refused = { ...PLAIN, status: 404 };
  assert.equal(answersFile(described, DOWNLOAD, refused), false);
});

test("a file above the limit is refused as every answer is", async () => {
  const { most_answer_megabytes: most } = Schema.decodeUnknownSync(
    settings.schema
  )({});
  const { answer } = await asked(
    FILE,
    giving("x".repeat(most * 1024 * 1024 + 1), "text/html")
  );
  assert.ok(answer._tag === "Failure");
  assert.equal(answer.failure._tag, "AnswerTooLarge");
});

test("a description names files by templates below a fixed first part", () => {
  assert.equal(whyNot(described), undefined);
  for (const path of ["/v1/avatar", "/files/{name}", "/a/{b}/c.{d}/{e*}/f"]) {
    assert.equal(whyNot(naming(path)), undefined, path);
  }
  const refused = [
    "",
    "/",
    "v1/file",
    "/{all*}",
    "/{first}/file",
    "/v1/{+raw}",
    "/v1/../file",
    "/v1/%66ile",
    "/v1//file",
    "//host/file",
    "/v1/file?all=1",
    "/v1/file#x",
    "/v1\\file",
    "/v1/{a}{b}",
    "/v1/{a*}/{b*}",
    "/v1/{",
    "/v1/{a-b}",
    `/v1/${"x".repeat(256)}`,
  ];
  for (const path of refused) {
    assert.match(whyNot(naming(path))?.text ?? "", /api\.files takes/u, path);
  }
  const marks = [
    ["/v1/{a}/file", "b"],
    ["/v1/{a*}", "a"],
    ["/v1/a", "a"],
  ] as const;
  for (const [path, slash] of marks) {
    assert.match(
      whyNot(naming(path, {}, [slash]))?.text ?? "",
      /slashes names placeholders/u,
      path
    );
  }
  const many = Array.from({ length: 65 }, (_, at) => ({
    method: "GET" as const,
    path: `/v1/${at}`,
  }));
  assert.match(
    whyNot({ ...described, api: { ...described.api, files: many } })?.text ??
      "",
    /at most 64/u
  );
});

test("a description that names a file where connect holds something back is refused", () => {
  const secret_answers = ["/v1/content/*/licence"];
  const CAPTURING = {
    captures: [{ field: "token", input: "token", path: "/v1/tokens/{id}/new" }],
  };
  const refused: readonly Service[] = [
    naming("/v1/boxes/{box}/variables"),
    naming("/v1/boxes/{box}/variables/{name}"),
    naming("/v1/boxes/{box}/Variables.json"),
    naming("/v1/boxes/{box}/{thing}"),
    naming("/v1/boxes/{box}/variables.{format}"),
    naming("/v1/boxes/{box}/variables{end}"),
    naming("/v1/boxes/{box}/{thing}", {}, ["box"]),
    naming("/v1/user_keys", {
      withhold: [{ fields: ["value"], path: "/v1/x/../user%5Fkeys" }],
    }),
    naming("/v1/content/{id}/licence.{format}", { secret_answers }),
    naming("/v1/content/{id}/cover", { secret_answers }, ["id"]),
    naming("/v1/tokens/{id}/file", { ...CAPTURING }, ["id"]),
    naming("/v1/boxes/{box}/file", { discovered: PLEX }),
    naming("/v1/boxes/{rest*}"),
    naming("/v1/{rest*}"),
    naming("/v1/content/{id}/licence", { secret_answers }),
    naming("/v1/content/{id}/{what}", { secret_answers }),
  ];
  for (const service of refused) {
    assert.match(
      whyNot(service)?.text ?? "",
      /connect has to read/u,
      service.api.files?.[0]?.path
    );
  }
  const taken = [
    naming("/v1/content/{id}/cover", { secret_answers }),
    // One name, as the description says, whatever it holds.
    naming("/v1/boxes/{box}/file", {}, ["box"]),
  ];
  for (const service of taken) {
    assert.equal(whyNot(service), undefined);
  }
});
