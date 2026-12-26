// The files GitLab hands out, by kind. Where GitLab keeps them in an object store it answers with a
// redirect there, so each kind goes through connect itself here, with only the network standing in.
import assert from "node:assert/strict";

import { request } from "connect/contracts";
import { AnswerTooLarge } from "connect/service";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { call, serve, waitFor } from "iii-effect";
import { test } from "vitest";

import { services } from "../../connect/src/accounts.ts";
import { requestLive } from "../../connect/src/functions.ts";
import { linkNewKeyLive } from "../../connect/src/keys.ts";
import { makeWorld } from "../../connect/tests/harness.ts";
import {
  apiGet,
  downloadArtifacts,
  downloadFile,
  downloadRepo,
  HELD_REPORTS,
  jobArtifact,
  NotOffered,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { gitlab, ok } from "./fixtures.ts";

type Asked = typeof downloadFile.input.Type;
const project = "team/engine";
const secret = "ab12".repeat(8);

const KINDS: readonly Asked[] = [
  { file_id: 9, kind: "package_file", package_id: 7, project },
  {
    kind: "generic_package_file",
    package: "engine",
    path: "engine.zip",
    project,
    version: "1.2.0",
  },
  { filename: "shot.png", kind: "upload", project, secret },
  { filename: "shot.png", group: "team/tools", kind: "upload", secret },
  { group: "team/tools", kind: "upload_by_id", upload_id: 3 },
  { kind: "upload_by_id", project, upload_id: 3 },
  { kind: "lfs_file", path: "assets/intro.mp4", project, ref: "main" },
  { kind: "export", project },
  { group: "team/tools", kind: "export" },
  { kind: "avatar", project },
  { group: "team/tools", kind: "avatar" },
  { job: "build", kind: "job_artifacts", project, ref: "fix/a" },
  {
    job: "build",
    kind: "job_artifacts",
    path: "coverage/index.html",
    project,
    ref: "fix/a",
  },
  { file_type: "sast", job_id: 5001, kind: "job_report", project },
];
const called = (asked: Asked) =>
  `${asked.kind}${"group" in asked ? " of a group" : ""}${"path" in asked ? ` at ${asked.path}` : ""}`;

const TOKEN = "made-up-token";
const STORE = "https://store.example.net/kept/1?signature=x";
/** Bytes that are no text, though the first is one JSON may begin with. */
const BYTES = Uint8Array.from([0x5b, 0x00, 0xff, 0xfe, 0x80]);
/** How a zip begins, and an empty one. */
const ZIPS = [
  Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x0a]),
  Uint8Array.from([0x50, 0x4b, 0x05, 0x06, 0x00]),
];

type Body = string | Uint8Array<ArrayBuffer>;
/** GitLab sending the request on to its store. */
const toStore = (location = STORE) =>
  new Response(null, { headers: { location }, status: 302 });
const file = (body: Body, type: string) =>
  new Response(body, { headers: { "content-type": type } });

/** What a call answers through connect itself, and the requests that went out for it. */
const throughConnect = async <A, E>(
  asked: Effect.Effect<A, E, Effect.Services<ReturnType<typeof call>>>,
  answers: (url: URL) => Response
) => {
  const went: { readonly token: boolean; readonly url: URL }[] = [];
  const { service: described } = service;
  // connect sends for a service's own worker only.
  const events: unknown[] = [];
  const world = makeWorld({
    caller: { worker: described.id },
    onEvent: (event) => {
      events.push(event);
    },
  });
  const defaults = Schema.decodeUnknownSync(settings.schema)({});
  const result = await Effect.runPromise(
    Effect.gen(function* download() {
      yield* services.set(described.id, described);
      yield* linkNewKeyLive.handler({
        key: TOKEN,
        service: described.id,
        site: "gitlab.com",
      });
      went.length = 0;
      return yield* asked.pipe(Effect.result);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          serve(requestLive),
          functions.pipe(Layer.provide(settings.of(defaults)))
        ).pipe(Layer.provideMerge(world.layer))
      ),
      Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
        await Promise.resolve();
        const out = new Request(input, init);
        const url = new URL(out.url);
        went.push({
          token: JSON.stringify([...out.headers]).includes(TOKEN),
          url,
        });
        return url.pathname === "/api/v4/user"
          ? Response.json({ id: 7, username: "ada" })
          : answers(url);
      })
    )
  );
  return { events, result, went };
};
/** GitLab's own address sends on to the store, which has these bytes. */
const kept = (bytes: Body, type: string) => (url: URL) =>
  url.host === "gitlab.com" ? toStore() : file(bytes, type);

for (const asked of KINDS) {
  test(`${called(asked)} comes whole from the store GitLab sends to, which gets nothing of the account's`, async () => {
    const { result, went } = await throughConnect(
      call(downloadFile, asked),
      kept(BYTES, "application/octet-stream")
    );
    assert.ok(result._tag === "Success", String(result));
    assert.deepEqual(result.success, {
      content: Buffer.from(BYTES).toString("base64"),
      content_type: "application/octet-stream",
      encoding: "base64",
    });
    assert.deepEqual(
      went.map(({ token, url }) => [url.host, token]),
      [
        ["gitlab.com", true],
        ["store.example.net", false],
      ]
    );
    assert.equal(went[1]?.url.href, STORE);
  });
}

test.each([301, 302, 303, 307, 308])(
  "what api::get is sent to the store for with a %i is no answer, and the store's address is nowhere",
  async (status) => {
    const { events, result, went } = await throughConnect(
      call(apiGet, { path: "/api/v4/projects/42/packages/generic/a/1/a.json" }),
      // GitLab writes the address into the body too.
      () =>
        new Response(`This resource has been moved temporarily to ${STORE}.`, {
          headers: { "content-type": "text/plain", location: STORE },
          status,
        })
    );
    assert.ok(result._tag === "Failure", String(result));
    assert.ok(result.failure instanceof NotOffered);
    assert.match(result.failure.route, /use gitlab::file::download/u);
    assert.match(result.failure.route, /a person opens in GitLab/u);
    assert.deepEqual(
      went.map(({ url }) => url.host),
      ["gitlab.com"]
    );
    await Effect.runPromise(
      waitFor("the read's wide event", () =>
        JSON.stringify(events).includes(apiGet.id)
      )
    );
    assert.doesNotMatch(
      JSON.stringify([result.failure, result.failure.message, events]),
      /store\.example|signature/u
    );
  }
);

const PAGE = "<!doctype html>\n<p>12 % covered</p>\n";
const JSON_FILE = '{\n  "access_token": "x"\n}\n';
/** Each could be read as an answer of GitLab's, and has to come as it is. */
const AS_THEY_ARE = [
  ["a page", PAGE, "text/html"],
  ["lines of JSON", '{"a":1}\n{"a":2}\n', "application/x-ndjson"],
  ["TOML", '[package]\nname = "engine"\n', "text/plain"],
  ["CSS", "[hidden] { display: none }\n", "text/css"],
  ["a version", "1.10\n", "text/plain"],
  ["a big number", '{ "id": 9007199254740993 }', "application/octet-stream"],
  ["a token of a test", JSON_FILE, "application/json"],
  ["a byte order mark", "\uFEFFa,b\n1,2\n", "text/csv"],
] as const;

for (const [what, text, type] of AS_THEY_ARE) {
  test(`${what} comes down as it is, from GitLab itself and from its store`, async () => {
    const asked = { kind: "lfs_file", path: "a/file", project } as const;
    const answers = await Promise.all(
      [() => file(text, type), kept(text, type)].map(
        async (from) => await throughConnect(call(downloadFile, asked), from)
      )
    );
    for (const { result } of answers) {
      assert.ok(result._tag === "Success", String(result));
      assert.deepEqual(result.success, {
        content: text,
        content_type: type,
        encoding: "text",
      });
    }
  });
}

for (const asked of KINDS) {
  test(`${called(asked)} is on the list of files connect hands on as they are`, async () => {
    const { result } = await throughConnect(call(downloadFile, asked), () =>
      file(JSON_FILE, "application/json")
    );
    assert.ok(result._tag === "Success", String(result));
    assert.equal(result.success.content, JSON_FILE);
  });
}

test("a job's artifacts, one file of them and a repository's archive come as they are too", async () => {
  const page = () => file(PAGE, "text/html");
  const one = await throughConnect(
    call(jobArtifact, { job_id: 5001, path: "coverage/index.html", project }),
    page
  );
  assert.ok(one.result._tag === "Success");
  assert.equal(one.result.success.content, PAGE);
  const whole = [
    call(downloadArtifacts, { job_id: 5001, project }),
    call(downloadRepo, { project }),
    call(downloadRepo, { format: "tar.gz", project }),
  ];
  const answers = await Promise.all(
    whole.map(async (asked) => await throughConnect(asked, page))
  );
  for (const { result } of answers) {
    assert.ok(result._tag === "Success", String(result));
    assert.equal(
      Buffer.from(result.success.base64, "base64").toString("utf-8"),
      PAGE
    );
  }
});

test("a variable's value stays back, also when it is asked for as a file", async () => {
  const { result } = await throughConnect(
    call(request, {
      answer: "base64",
      method: "GET",
      params: { project },
      path: "/api/v4/projects/{project}/variables",
      service: "gitlab",
    }),
    () => file('[{"key":"A","value":"of-a-test"}]', "application/json")
  );
  assert.ok(result._tag === "Success", String(result));
  assert.equal(
    Buffer.from(String(result.success.body), "base64").toString("utf-8"),
    '[{"key":"A","value":"[withheld]"}]'
  );
});

test("a GitLab that does not know a job's reports by type is not taken for one that does", async () => {
  const asked = {
    file_type: "junit",
    job_id: 5001,
    kind: "job_report",
    project,
  } as const;
  const answers = await Promise.all(
    ZIPS.map(
      async (zip) =>
        await throughConnect(call(downloadFile, asked), () =>
          file(zip, "application/zip")
        )
    )
  );
  for (const { result } of answers) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      String(result)
    );
    assert.match(result.failure.route, /gitlab::job::artifacts/u);
  }
});

test("a report that can hold secrets is not asked for, and the refusal says who opens it", async () => {
  for (const file_type of HELD_REPORTS) {
    const { run, sent } = gitlab(ok("x"));
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    const result = await run(
      call(downloadFile, { file_type, job_id: 1, kind: "job_report", project })
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
    assert.match(result.failure.message, new RegExp(file_type, "u"));
    assert.match(result.failure.route, /a person opens it in GitLab/u);
    assert.equal(sent.length, 0);
  }
});

/** A download of a file that held the account's token, and of one that did not: each says which. */
const saysWhenChanged = async <A extends { readonly blanked?: true }, E>(
  asked: Effect.Effect<A, E, Effect.Services<ReturnType<typeof call>>>
) => {
  for (const held of [true, false]) {
    // oxlint-disable-next-line no-await-in-loop -- every worker of a process writes its events to one place
    const { events, result } = await throughConnect(asked, () =>
      file(held ? `<p>${TOKEN}</p>` : PAGE, "text/html")
    );
    assert.ok(result._tag === "Success", String(result));
    assert.equal(result.success.blanked, held ? true : undefined);
    assert.doesNotMatch(JSON.stringify(result.success), new RegExp(TOKEN, "u"));
    // oxlint-disable-next-line no-await-in-loop -- as above
    await Effect.runPromise(
      waitFor("what the wide event says of the file", () =>
        JSON.stringify(events).includes(`"file_changed":${held}`)
      )
    );
  }
};
test("a file that held the account's token says that something in it was changed, and only then", async () => {
  await saysWhenChanged(call(downloadFile, { kind: "avatar", project }));
  await saysWhenChanged(
    call(jobArtifact, { job_id: 5001, path: "a.html", project })
  );
  await saysWhenChanged(call(downloadRepo, { project }));
  await saysWhenChanged(call(downloadArtifacts, { job_id: 5001, project }));
});

test("a store without HTTPS is not asked, and the refusal says so", async () => {
  const { result, went } = await throughConnect(
    call(downloadFile, { kind: "avatar", project }),
    () => toStore("http://store.example.net/kept/1")
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotOffered,
    String(result)
  );
  assert.match(result.failure.reason, /without HTTPS/u);
  assert.equal(went.length, 1);
});

test("a text comes back as text, and a file above connect's limit names the setting", async () => {
  const asked = { kind: "lfs_file", path: "a.csv", project } as const;
  const { run } = gitlab({
    body: Buffer.from("a,b\n1,ü\n").toString("base64"),
    content_type: "text/csv",
    status: 200,
  });
  const read = await run(call(downloadFile, asked));
  assert.ok(read._tag === "Success");
  assert.deepEqual(read.success, {
    content: "a,b\n1,ü\n",
    content_type: "text/csv",
    encoding: "text",
  });
  const large = gitlab(
    new AnswerTooLarge({ bytes: 2e7, most: 10_485_760, service: "gitlab" })
  );
  const refused = await large.run(call(downloadFile, asked));
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NotOffered
  );
  assert.match(refused.failure.route, /most_answer_megabytes/u);
});

/** As an agent may write it, whatever its fields are. */
const asGiven = Schema.decodeUnknownOption(downloadFile.input);
test("a call that names no one place, another kind's field or a way out of its path is refused", () => {
  const upload = { filename: "a.png", kind: "upload", project, secret };
  const generic = {
    kind: "generic_package_file",
    package: "engine",
    path: "a.zip",
    project,
    version: "1",
  };
  assert.equal(asGiven(upload)._tag, "Some");
  assert.equal(asGiven(generic)._tag, "Some");
  const refused = [
    { kind: "avatar" },
    { group: "team", kind: "export", project },
    { branch: "main", kind: "lfs_file", path: "a", project },
    { kind: "secure_file", project },
    { kind: "terraform_state", project },
    { kind: "release_asset", project },
    { ...upload, secret: "../../secure_files/5" },
    { ...upload, filename: "../../../secure_files/5/download" },
    { ...upload, filename: ".." },
    { ...generic, package: "a/b" },
    { ...generic, version: ".." },
    { ...generic, path: "../../terraform/state/x" },
    { ...generic, path: "a//b" },
    { ...generic, version: "%2e%2e" },
    { ...generic, path: "a/%2E." },
    { ...upload, filename: "%2e" },
    { ...upload, filename: "a\uD800" },
    { kind: "lfs_file", path: "/a", project },
    { kind: "lfs_file", path: "a//b", project },
    { job: "a", kind: "job_artifacts", project, ref: "/main" },
    { file_type: "archive", job_id: 1, kind: "job_report", project },
    { kind: "lfs_file", path: "%2e%2e", project },
    { job: "a", kind: "job_artifacts", project, ref: "%2e%2e" },
    { job: "a", kind: "job_artifacts", project, ref: "../x" },
  ];
  for (const given of refused) {
    assert.equal(asGiven(given)._tag, "None", JSON.stringify(given));
  }
});

test("api::get refuses a file that is no text and names the function for it, and hands on a text", async () => {
  const path = "/api/v4/projects/42/packages/7/package_files/9/download";
  // The first byte is none that JSON begins with.
  const damaged = Buffer.from(BYTES.with(0, 0x50)).toString("utf-8");
  const read = async (body: Schema.Json, content_type: string) =>
    await gitlab({ ...ok(body), content_type }).run(call(apiGet, { path }));
  const files = await Promise.all([
    read(damaged, "application/octet-stream"),
    read(damaged, "text/plain"),
    read(damaged, ""),
    read("GIF89a\uFFFD", "image/gif"),
  ]);
  for (const result of files) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
    assert.match(result.failure.route, /use gitlab::file::download/u);
  }
  const texts = await Promise.all([
    read("a,b\n", "application/octet-stream"),
    read("caf\uFFFD", "text/plain; charset=utf-8"),
    read("caf\uFFFD", "application/xml"),
    read("caf\uFFFD", "image/svg+xml"),
    read("one\0two", "application/octet-stream"),
    read("one\0two", "text/plain"),
    read({ title: "caf\uFFFD" }, "application/json"),
  ]);
  assert.ok(texts.every(({ _tag }) => _tag === "Success"));
  // One that begins like JSON and is none: connect says so, and hands on nothing of it.
  const begun = Buffer.from(BYTES).toString("utf-8");
  const noted = await read(begun, "application/octet-stream");
  assert.ok(noted._tag === "Success");
  assert.deepEqual(noted.success.body, {
    bytes: Buffer.byteLength(begun),
    note: "an answer that could not be read, so nothing of it is passed on",
  });
});
