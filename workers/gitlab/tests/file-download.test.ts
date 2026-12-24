// The files GitLab hands out, by kind. Where GitLab keeps them in an object store it answers with a
// redirect there, so each kind goes through connect itself here, with only the network standing in.
import assert from "node:assert/strict";

import { AnswerTooLarge } from "connect/service";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { services } from "../../connect/src/accounts.ts";
import { requestLive } from "../../connect/src/functions.ts";
import { linkNewKeyLive } from "../../connect/src/keys.ts";
import { makeWorld } from "../../connect/tests/harness.ts";
import { apiGet, downloadFile, NotOffered } from "../src/contracts.ts";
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
  { filename: "shot.png", group: "team", kind: "upload", secret },
  { kind: "upload_by_id", project, upload_id: 3 },
  { kind: "lfs_file", path: "assets/intro.mp4", project, ref: "main" },
  { kind: "export", project },
  { group: "team", kind: "export" },
  { kind: "avatar", project },
  { group: "team", kind: "avatar" },
  { job: "build", kind: "job_artifacts", project, ref: "main" },
  {
    job: "build",
    kind: "job_artifacts",
    path: "out/engine.zip",
    project,
    ref: "main",
  },
];
const called = (asked: Asked) =>
  `${asked.kind}${"group" in asked ? " of a group" : ""}${"path" in asked ? ` at ${asked.path}` : ""}`;

const TOKEN = "made-up-token";
const STORE = "https://store.example.net/kept/1?signature=x";
/** Bytes that are no text: the first of a zip, and some no UTF-8 has. */
const BYTES = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0xfe, 0x80]);

/** What the function answers through connect itself, and the requests that went out for it. */
const throughConnect = async (asked: Asked, location: string) => {
  const went: { readonly token: boolean; readonly url: URL }[] = [];
  const world = makeWorld();
  const { service: described } = service;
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
      return yield* call(downloadFile, asked).pipe(Effect.result);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          serve(requestLive),
          functions.pipe(Layer.provide(settings.of(defaults)))
        ).pipe(Layer.provideMerge(world.layer))
      ),
      Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
        await Promise.resolve();
        const request = new Request(input, init);
        const url = new URL(request.url);
        went.push({
          token: JSON.stringify([...request.headers]).includes(TOKEN),
          url,
        });
        if (url.pathname === "/api/v4/user") {
          return Response.json({ id: 7, username: "ada" });
        }
        return url.host === "gitlab.com"
          ? new Response(null, { headers: { location }, status: 302 })
          : new Response(BYTES, {
              headers: { "content-type": "application/octet-stream" },
            });
      })
    )
  );
  return { result, went };
};

for (const asked of KINDS) {
  test(`${called(asked)} comes whole from the store GitLab sends to, which gets nothing of the account's`, async () => {
    const { result, went } = await throughConnect(asked, STORE);
    assert.ok(result._tag === "Success", String(result));
    assert.deepEqual(result.success, {
      content: BYTES.toString("base64"),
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

test("a store without HTTPS is not asked, and the refusal says so", async () => {
  const { result, went } = await throughConnect(
    { kind: "avatar", project },
    "http://store.example.net/kept/1"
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
    { job: "a", kind: "job_artifacts", project, ref: "../x" },
  ];
  for (const given of refused) {
    assert.equal(asGiven(given)._tag, "None", JSON.stringify(given));
  }
});

test("api::get refuses a file that is no text and names the function for it, and hands on a text", async () => {
  const path = "/api/v4/projects/42/packages/7/package_files/9/download";
  const damaged = BYTES.toString("utf-8");
  const read = async (body: Schema.Json, content_type: string) =>
    await gitlab({ ...ok(body), content_type }).run(call(apiGet, { path }));
  const files = await Promise.all([
    read(damaged, "application/octet-stream"),
    read(damaged, "text/plain"),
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
    read({ title: "caf\uFFFD" }, "application/json"),
  ]);
  assert.ok(texts.every(({ _tag }) => _tag === "Success"));
});
