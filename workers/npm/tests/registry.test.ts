// Publishing and the rest on a test worker with stand-ins for connect, storage and the approval
// gate. The package files are real ones, packed here, and nothing reaches npm.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { refusedWith, wentTo, withConnect } from "connect/testing";
import { Effect, Schema } from "effect";
import { call, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { getObject } from "iii-effect-adapters/storage";
import { GateStandIn } from "person-approval/testing";
import { create } from "tar";
import { beforeEach, test } from "vitest";

import {
  deprecatePackage,
  getPackage,
  listPackages,
  NeedsPersonApproval,
  PackageRefused,
  publishPackage,
  removeTag,
  ServiceRefused,
  setTag,
  stagePackage,
} from "../src/contracts.ts";
import * as functions from "../src/functions.ts";
import { service } from "../src/service.ts";

const NAME = "@fixture/tool";
const fromSession = { metadata: { __harness_session: "s_1" } };
const gate = new GateStandIn();
beforeEach(() => {
  gate.clear();
});

/** The parts of a package.json a case changes. */
interface Fixture {
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly main?: string;
  readonly directories?: Readonly<Record<string, string>>;
  readonly patchedDependencies?: Readonly<Record<string, string>>;
  readonly private?: boolean;
  readonly publishConfig?: Readonly<Record<string, string>>;
}
/** A package file as npm pack makes it: everything under `package/`. */
const pack = async (
  manifest: Fixture,
  extra: Readonly<Record<string, string>> = {},
  before = ""
) => {
  const folder = await mkdtemp(path.join(tmpdir(), "npm-fixture-"));
  try {
    await mkdir(path.join(folder, "package"));
    await writeFile(
      path.join(folder, "package", "package.json"),
      `${before}${JSON.stringify(manifest)}`
    );
    await writeFile(path.join(folder, "package", "README.md"), "# Tool\n");
    for (const [name, text] of Object.entries(extra)) {
      const at = path.join(folder, "package", name);
      mkdirSync(path.dirname(at), { recursive: true });
      writeFileSync(at, text);
    }
    const file = path.join(folder, "fixture.tgz");
    await create({ cwd: folder, file, gzip: true, portable: true }, [
      "package",
    ]);
    return await readFile(file);
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
};

const integrityOf = (bytes: Uint8Array) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

const releaseOf = (bytes: Uint8Array) =>
  ({
    access: "public",
    account: "work",
    file: { bucket: "files", key: "tool.tgz" },
    integrity: integrityOf(bytes),
    package: NAME,
    tag: "latest",
    version: "1.4.0",
  }) as const;

const standIn = (
  bytes: Uint8Array,
  answer: Parameters<typeof withConnect>[1],
  asked: string[] = []
) =>
  withConnect(
    serve(
      ...Object.values(functions),
      gate.consume,
      implement(getObject, ({ bucket }) =>
        Effect.sync(() => {
          asked.push(bucket);
          return {
            body_base64: Buffer.from(bytes).toString("base64"),
            content_type: "application/gzip",
            etag: "e1",
            length: bytes.length,
            offset: 0,
            size: bytes.length,
          };
        })
      )
    ),
    answer,
    { caller: { worker: "harness" }, service: service.service }
  );

const none = new Uint8Array();
const ok = { body: { success: true }, status: 200 };
const plain = { name: NAME, version: "1.4.0" };

const Sent = Schema.Struct({
  _attachments: Schema.Record(
    Schema.String,
    Schema.Struct({ data: Schema.String, length: Schema.Int })
  ),
  access: Schema.NullOr(Schema.String),
  "dist-tags": Schema.Record(Schema.String, Schema.String),
  name: Schema.String,
  versions: Schema.Record(
    Schema.String,
    Schema.Struct({
      _id: Schema.String,
      dist: Schema.Struct({
        integrity: Schema.String,
        shasum: Schema.String,
        tarball: Schema.String,
      }),
      readme: Schema.String,
    })
  ),
});

test("an approved publish sends npm exactly the approved file, once", async () => {
  const bytes = await pack({ ...plain, description: "A tool" });
  const release = releaseOf(bytes);
  gate.allow(publishPackage, release, "s_1");
  const { run, sent } = standIn(bytes, ok);
  const result = await run(call(publishPackage, release, fromSession));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    name: NAME,
    tag: "latest",
    url: "https://www.npmjs.com/package/@fixture/tool/v/1.4.0",
    version: "1.4.0",
  });
  assert.deepEqual(sent.map(wentTo), ["PUT /%40fixture%2Ftool"]);
  const body = Schema.decodeUnknownSync(Sent)(sent[0]?.body);
  assert.deepEqual(body["dist-tags"], { latest: "1.4.0" });
  assert.equal(body.access, "public");
  assert.deepEqual(body._attachments, {
    "@fixture/tool-1.4.0.tgz": {
      data: bytes.toString("base64"),
      length: bytes.length,
    },
  });
  assert.deepEqual(body.versions["1.4.0"], {
    _id: "@fixture/tool@1.4.0",
    dist: {
      integrity: release.integrity,
      shasum: createHash("sha1").update(bytes).digest("hex"),
      tarball:
        "http://registry.npmjs.org/@fixture/tool/-/@fixture/tool-1.4.0.tgz",
    },
    readme: "# Tool\n",
  });
  const again = await run(call(publishPackage, release, fromSession));
  assert.ok(
    again._tag === "Failure" && again.failure instanceof NeedsPersonApproval
  );
  assert.equal(sent.length, 1);
});

const same = { account: "work", package: NAME, version: "1.4.0" };
type Asked = Effect.Effect<void, unknown, IIIWorker>;
const unapproved: readonly (readonly [string, (bytes: Uint8Array) => Asked])[] =
  [
    [
      "deprecated",
      () =>
        call(
          deprecatePackage,
          { ...same, message: "Broken" },
          fromSession
        ).pipe(Effect.asVoid),
    ],
    [
      "published",
      (bytes) =>
        call(publishPackage, releaseOf(bytes), fromSession).pipe(Effect.asVoid),
    ],
    [
      "staged",
      (bytes) =>
        call(stagePackage, releaseOf(bytes), fromSession).pipe(Effect.asVoid),
    ],
    [
      "tagged",
      () =>
        call(setTag, { ...same, tag: "next" }, fromSession).pipe(Effect.asVoid),
    ],
    [
      "untagged",
      () =>
        call(
          removeTag,
          { account: "work", package: NAME, tag: "next" },
          fromSession
        ).pipe(Effect.asVoid),
    ],
  ];

for (const [what, asking] of unapproved) {
  test(`nothing is ${what} without the person's approval`, async () => {
    const bytes = await pack(plain);
    const { run, sent } = standIn(bytes, ok);
    const result = await run(asking(bytes));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
    );
    assert.deepEqual(sent, []);
  });
}

const refusals: readonly (readonly [
  string,
  Fixture,
  { integrity?: string },
])[] = [
  ["another version", { ...plain, version: "1.4.1" }, {}],
  ["another package", { ...plain, name: "@fixture/other" }, {}],
  ["a private package", { ...plain, private: true }, {}],
  [
    "another registry",
    { ...plain, publishConfig: { registry: "https://npm.example.com/" } },
    {},
  ],
  [
    "another registry for the package's scope",
    {
      ...plain,
      publishConfig: { "@fixture:registry": "https://npm.example.com/" },
    },
    {},
  ],
  [
    "an access the person was not shown",
    { ...plain, publishConfig: { access: "restricted" } },
    {},
  ],
  [
    "a file swapped after the approval",
    plain,
    { integrity: integrityOf(new Uint8Array([1])) },
  ],
];

for (const [what, manifest, change] of refusals) {
  test(`${what} is refused before npm hears of it`, async () => {
    const bytes = await pack(manifest);
    const release = { ...releaseOf(bytes), ...change };
    gate.allow(publishPackage, release, "s_1");
    const { run, sent } = standIn(bytes, ok);
    const result = await run(call(publishPackage, release, fromSession));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof PackageRefused
    );
    assert.deepEqual(sent, []);
  });
}

type Release = ReturnType<typeof releaseOf>;
type Elsewhere = Omit<Release, "file"> & {
  readonly file: { bucket: string; key: string };
};
const sends: readonly (readonly [string, (release: Elsewhere) => Asked])[] = [
  [
    "published",
    (release) => {
      gate.allow(publishPackage, release, "s_1");
      return call(publishPackage, release, fromSession).pipe(Effect.asVoid);
    },
  ],
  [
    "staged",
    (release) => {
      gate.allow(stagePackage, release, "s_1");
      return call(stagePackage, release, fromSession).pipe(Effect.asVoid);
    },
  ],
];

for (const [what, send] of sends) {
  test(`nothing in another bucket is ${what}, and storage is not asked`, async () => {
    const bytes = await pack(plain);
    const asked: string[] = [];
    const { run, sent } = standIn(bytes, ok, asked);
    const result = await run(
      send({
        ...releaseOf(bytes),
        file: { bucket: "elsewhere", key: "tool.tgz" },
      })
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof PackageRefused
    );
    assert.match(result.failure.reason, /^package files are read from one/u);
    assert.deepEqual(asked, []);
    assert.deepEqual(sent, []);
  });
}

test("nothing on this machine that the package points at reaches npm", async () => {
  const secret = path.join(tmpdir(), `npm-canary-${process.pid}`);
  await writeFile(secret, "canary-value");
  const up = "../".repeat(12);
  const bytes = await pack(plain, {
    ".git/HEAD": `ref: ${up}${secret.slice(1)}`,
    ".git/packed-refs": "",
  });
  const release = releaseOf(bytes);
  gate.allow(publishPackage, release, "s_1");
  const { run, sent } = standIn(bytes, ok);
  const result = await run(call(publishPackage, release, fromSession));
  await rm(secret);
  assert.equal(result._tag, "Success");
  const body = JSON.stringify(sent[0]?.body);
  assert.doesNotMatch(body, /canary-value|gitHead/u);
});

test("a small file that unpacks to more than a package may is refused", async () => {
  const bytes = gzipSync(Buffer.alloc(101 * 1024 * 1024));
  const release = releaseOf(bytes);
  gate.allow(publishPackage, release, "s_1");
  const { run, sent } = standIn(bytes, ok);
  const result = await run(call(publishPackage, release, fromSession));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof PackageRefused
  );
  assert.deepEqual(sent, []);
});

const Versions = Schema.Struct({
  versions: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, Schema.Unknown)
  ),
});

/** What npm is sent of version 1.4.0 for a package file, or why it was refused. */
const published = async (
  bytes: Uint8Array,
  change: { readonly access?: "public" | "restricted" } = {}
) => {
  const release = { ...releaseOf(bytes), ...change };
  gate.allow(publishPackage, release, "s_1");
  const { run, sent } = standIn(bytes, ok);
  const result = await run(call(publishPackage, release, fromSession));
  if (result._tag === "Failure") {
    assert.ok(
      result.failure instanceof PackageRefused,
      JSON.stringify(result.failure)
    );
    assert.deepEqual(sent, []);
    return { refused: result.failure.reason, version: undefined };
  }
  const { versions } = Schema.decodeUnknownSync(Versions)(sent[0]?.body);
  return { refused: undefined, version: versions["1.4.0"] };
};

for (const folder of ["bin", "bin/", "./bin/", "/bin"]) {
  test(`the commands in ${folder} go with the package, hidden files aside`, async () => {
    const { version } = await published(
      await pack(
        { ...plain, directories: { bin: folder } },
        { "bin/.hid": "", "bin/tool.js": "" }
      )
    );
    assert.deepEqual(version?.bin, { "tool.js": "bin/tool.js" });
  });
}

test("a package that names all of itself as its commands is refused", async () => {
  const { refused } = await published(
    await pack({ ...plain, directories: { bin: "." } })
  );
  assert.equal(refused, "its directories.bin names the whole package.");
});

test("the types beside the main file are named, as npm names them", async () => {
  const { version } = await published(
    await pack({ ...plain, main: "lib/tool.js" }, { "lib/tool.d.ts": "" })
  );
  assert.equal(version?.types, "./lib/tool.d.ts");
});

test("a package.json that starts with a byte order mark is read", async () => {
  const { version } = await published(await pack(plain, {}, "\uFEFF"));
  assert.equal(version?.version, "1.4.0");
});

test("private in publishConfig is npm's other word for restricted", async () => {
  const { refused } = await published(
    await pack({ ...plain, publishConfig: { access: "private" } }),
    { access: "restricted" }
  );
  assert.equal(refused, undefined);
});

/** One entry of an archive, written by hand: what npm pack never makes. */
const entry = (name: string, text: string, type = "0") => {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${text.length.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  header.write("        ", 148);
  header.write(type, 156);
  header.write("ustar\u000000", 257);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const body = Buffer.alloc(Math.ceil(text.length / 512) * 512);
  body.write(text);
  return Buffer.concat([header, body]);
};
const good = entry("package/package.json", JSON.stringify(plain));
const evil = JSON.stringify({ ...plain, version: "6.6.6" });
const end = Buffer.alloc(1024);

test("an archive written by hand, with no readme or description, is read like npm pack's", async () => {
  const { refused, version } = await published(
    gzipSync(Buffer.concat([good, end]))
  );
  assert.equal(refused, undefined);
  assert.equal(version?.version, "1.4.0");
});

const twoFaced: readonly (readonly [string, readonly Buffer[]])[] = [
  ["a path with a dot", [good, entry("package/./package.json", evil), end]],
  [
    "a path with two slashes",
    [good, entry("package//package.json", evil), end],
  ],
  ["other letters", [good, entry("package/PACKAGE.JSON", evil), end]],
  ["the same path again", [good, entry("package/package.json", evil), end]],
  [
    "another kind of file",
    [good, entry("package/package.json", evil, "7"), end],
  ],
  [
    "a place after the end",
    [good, Buffer.alloc(512), entry("package/package.json", evil), end],
  ],
  ["a way out of the package", [good, entry("package/../x", "x"), end]],
];

for (const [what, parts] of twoFaced) {
  test(`a second package.json under ${what} is refused, since npm may read that one`, async () => {
    const { refused } = await published(gzipSync(Buffer.concat(parts)));
    assert.match(refused ?? "", /not one that npm pack made/u);
  });
}

test("a package.json too large to read in good time is refused", async () => {
  const { refused } = await published(
    await pack({ ...plain, description: "x".repeat(300 * 1024) })
  );
  assert.equal(refused, "its package.json is larger than 256 KiB.");
});

test("commands in a folder and a native addon's build reach npm as npm sends them", async () => {
  const bytes = await pack(
    { ...plain, directories: { bin: "./bin" }, patchedDependencies: {} },
    { "bin/tool.js": "", "binding.gyp": "{}" }
  );
  const release = releaseOf(bytes);
  gate.allow(publishPackage, release, "s_1");
  const { run, sent } = standIn(bytes, ok);
  await run(call(publishPackage, release, fromSession));
  const Built = Schema.Struct({
    versions: Schema.Struct({
      "1.4.0": Schema.Record(Schema.String, Schema.Unknown),
    }),
  });
  const version = Schema.decodeUnknownSync(Built)(sent[0]?.body).versions[
    "1.4.0"
  ];
  assert.deepEqual(version?.bin, { "tool.js": "bin/tool.js" });
  assert.deepEqual(version.scripts, { install: "node-gyp rebuild" });
  assert.ok(!("patchedDependencies" in version));
});

test("a file that is no package is refused before npm hears of it", async () => {
  const bytes = Buffer.from("not a package");
  const release = releaseOf(bytes);
  gate.allow(publishPackage, release, "s_1");
  const { run, sent } = standIn(bytes, ok);
  const result = await run(call(publishPackage, release, fromSession));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof PackageRefused
  );
  assert.deepEqual(sent, []);
});

test("a token that may only stage says so in npm's code", async () => {
  const bytes = await pack(plain);
  const release = releaseOf(bytes);
  gate.allow(publishPackage, release, "s_1");
  const { run } = standIn(bytes, {
    body: { code: "E_STAGE_REQUIRED", error: "words of npm's" },
    status: 403,
  });
  const result = await run(call(publishPackage, release, fromSession));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), {
    code: "E_STAGE_REQUIRED",
    status: 403,
  });
});

test("staging hands npm the same document and answers its stage id", async () => {
  const bytes = await pack(plain);
  const release = releaseOf(bytes);
  gate.allow(stagePackage, release, "s_1");
  const { run, sent } = standIn(bytes, {
    body: { stageId: "stage-1" },
    status: 200,
  });
  const result = await run(call(stagePackage, release, fromSession));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.stage_id, "stage-1");
  assert.deepEqual(sent.map(wentTo), [
    "POST /-/stage/package/%40fixture%2Ftool",
  ]);
  assert.equal(
    Schema.decodeUnknownSync(Sent)(sent[0]?.body).versions["1.4.0"]?.dist
      .integrity,
    release.integrity
  );
});

test("a tag is moved and removed at npm's own address for it", async () => {
  const move = {
    account: "work",
    package: NAME,
    tag: "next",
    version: "1.4.0",
  };
  const remove = { account: "work", package: NAME, tag: "next" };
  gate.allow(setTag, move, "s_1");
  gate.allow(removeTag, remove, "s_1");
  const { run, sent } = standIn(none, ok);
  const moved = await run(call(setTag, move, fromSession));
  assert.equal(moved._tag, "Success");
  const removed = await run(call(removeTag, remove, fromSession));
  assert.equal(removed._tag, "Success");
  assert.deepEqual(sent.map(wentTo), [
    "PUT /-/package/%40fixture%2Ftool/dist-tags/next",
    "DELETE /-/package/%40fixture%2Ftool/dist-tags/next",
  ]);
  assert.equal(sent[0]?.body, "1.4.0");
});

const document = {
  _rev: "3-abc",
  "dist-tags": { latest: "1.4.0" },
  name: NAME,
  time: {
    "1.3.0": "2026-01-01T00:00:00.000Z",
    "1.4.0": "2026-02-01T00:00:00.000Z",
    created: "2026-01-01T00:00:00.000Z",
  },
  versions: {
    "1.3.0": { deprecated: "Use 1.4.0", name: NAME },
    "1.4.0": { deprecated: "", name: NAME },
  },
};

test("deprecating changes one version's message and keeps npm's revision", async () => {
  const input = {
    account: "work",
    message: "Broken, use 1.4.0",
    package: NAME,
    version: "1.3.0",
  };
  gate.allow(deprecatePackage, input, "s_1");
  const { run, sent } = standIn(none, { body: document, status: 200 });
  const result = await run(call(deprecatePackage, input, fromSession));
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent.map(wentTo), [
    "GET /%40fixture%2Ftool?write=true",
    "PUT /%40fixture%2Ftool",
  ]);
  assert.deepEqual(sent[1]?.body, {
    ...document,
    versions: {
      ...document.versions,
      "1.3.0": { deprecated: "Broken, use 1.4.0", name: NAME },
    },
  });
});

test("reading a package gives its tags and newest versions first", async () => {
  const { run } = standIn(none, { body: document, status: 200 });
  const result = await run(call(getPackage, { limit: 1, package: NAME }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    name: NAME,
    tags: { latest: "1.4.0" },
    version_count: 2,
    versions: [{ published_at: "2026-02-01T00:00:00.000Z", version: "1.4.0" }],
  });
});

test("the packages listed are those of the token's own user", async () => {
  const { run, sent } = standIn(none, (asked) =>
    asked.path === "/-/whoami"
      ? { body: { username: "fixture" }, status: 200 }
      : { body: { [NAME]: "write" }, status: 200 }
  );
  const result = await run(call(listPackages, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    packages: [{ access: "write", name: NAME }],
  });
  assert.deepEqual(sent.map(wentTo), [
    "GET /-/whoami",
    "GET /-/user/fixture/package",
  ]);
});

test("a 403 while listing explains the key's permission and keeps the status", async () => {
  const { run } = standIn(none, (asked) =>
    asked.path === "/-/whoami"
      ? { body: { username: "fixture" }, status: 200 }
      : { body: { error: "registry detail" }, status: 403 }
  );
  const result = await run(call(listPackages, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(result.failure.status, 403);
  assert.match(
    result.failure.reason,
    /key may lack permission to list packages/u
  );
  assert.ok(!result.failure.reason.includes("registry detail"));
});

test("listing leaves other registry failures alone", async () => {
  const { run } = standIn(none, { body: {}, status: 404 });
  const result = await run(call(listPackages, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(result.failure.status, 404);
  assert.doesNotMatch(result.failure.reason, /permission to list packages/u);
});
