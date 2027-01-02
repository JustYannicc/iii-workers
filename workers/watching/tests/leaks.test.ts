// The leak scan a service behind the layer runs over what it writes, proven on planted samples.
// Every name planted here is made up, in the shapes a site's internals take.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import {
  contractTexts,
  serviceTexts,
  keys,
  layerNames,
  literals,
  patterns,
  scanForLeaks,
  sourceStrings,
} from "../src/testing.ts";

const SITE = "example.tv";

/** What the scan finds in one text, with nothing known. */
const found = (text: string, known: readonly string[] = []) =>
  scanForLeaks([{ text, where: "sample" }], SITE, new Set(known)).map(
    ({ what }) => what
  );

/** An address, a host, a path and a credential word, in the shapes prose writes them. */
const PROSE = [
  /https?:\/\//iu,
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?!(?:ts|js|mjs|json|ya?ml|md|html)\b)[a-z]{2,}\b/iu,
  /(?:^|[\s`'"(])\/[\w.-]+\/[\w.:<>-]+/u,
  /\b(?:bearer|authorization|cookies?|tokens?|headers?)\b/iu,
];

test("an address, a host, a path and a credential word are caught as prose writes them", () => {
  const caught = [
    "Authorization: Bearer abc",
    "Cookie: visit=1",
    "Token refresh happens daily.",
    "It sends X-CSRF-Token.",
    "It sends the headers.",
    "See https://example.com",
    "It calls api.example.com.",
    "It reads /feed/items for it.",
    "It reads /api/v1/feed.",
    "It reads /library/video/episodes for it.",
  ];
  for (const text of caught) {
    assert.ok(
      PROSE.some((pattern) => pattern.test(text)),
      text
    );
    assert.notDeepEqual(found(text), [], text);
  }
});

test("a bare identifier is caught in every shape code writes it, which no prose pattern matches", () => {
  const planted = [
    "feed_items",
    "sessionKey",
    "_visitor",
    "FeedItems",
    "FEED_ITEMS",
    "X-Feed-Key",
    "X-API-Key",
    "x-api-key",
    "x-session-id",
    "PHPSESSID",
    "VHXSession",
    "NebulaJWT",
    "OTTVideo",
    "__NEXT_DATA__",
    "__cf_bm",
  ];
  for (const name of planted) {
    const text = `The pages read ${name} for the person.`;
    for (const pattern of PROSE) {
      assert.doesNotMatch(text, pattern);
    }
    assert.ok(found(text).includes(name), name);
  }
});

test("a name after a dot is caught, and a credential word inside a code name", () => {
  assert.deepEqual(found("It reads data.feed_items."), ["feed_items"]);
  assert.deepEqual(found("It keeps visit_token."), ["token", "visit_token"]);
  assert.deepEqual(found("It sends visitCookie."), ["Cookie", "visitCookie"]);
  for (const name of [
    "csrftoken",
    "sessionid",
    "apikey",
    "sessid",
    "API key",
    "session id",
    "JWT",
    "CSRF",
    "API keys",
    "session ids",
    "jwts",
  ]) {
    assert.notDeepEqual(found(`It sends the ${name}.`), [], name);
  }
});

test("a name the service or the layer publishes is not a leak, and plain prose is not one", () => {
  assert.deepEqual(found("Pass next_cursor back.", ["next_cursor"]), []);
  const names = layerNames();
  assert.ok(names.has("next_cursor"));
  assert.ok(names.has("not_offered"));
  assert.ok(!names.has("feed_items"));
  for (const prose of [
    "Released on 12/01/2026.",
    "Its series/seasons/episodes, in order.",
    "Add to My List, or watch-later, and/or take it off.",
    "The README says what it needs.",
    "Its tests are tests/scan.test.ts and tests/approval.test.ts.",
  ]) {
    assert.deepEqual(found(prose), [], prose);
  }
  // A product name reads like code; the service names the ones its prose uses as known.
  assert.deepEqual(
    found("Creators from YouTube, formerly CollegeHumor.", [
      "YouTube",
      "CollegeHumor",
    ]),
    []
  );
});

test("a bare name planted anywhere in a contract's schema is caught: description, example, failure, type name, pattern", () => {
  class Refused extends Schema.TaggedError<Refused>()("Refused", {
    reason: Schema.String.annotate({ description: "It sends feed_cookie_id." }),
  }) {}
  const Payload = Schema.Struct({
    kind: Schema.String.check(Schema.isPattern(/^api_v2_feed$/u)),
    page: Schema.String.check(
      Schema.isPattern(
        /^(?:https:\/\/content\.api\.example\.com\/library\/video\/)?[a-z0-9-]+$/u
      )
    ),
  }).annotate({
    examples: [{ kind: "visit_auth_info", page: "a-video" }],
    identifier: "FeedItemsPayload",
  });
  const planted = defineFunction({
    description: "Reads feed_items for the person.",
    error: Refused,
    id: "example::planted::get",
    input: Schema.Struct({
      payload: Payload,
      ref: Schema.String.annotate({
        description: "The sessionKey of the visit.",
        examples: ["visit_ref_id"],
      }),
    }),
    output: Schema.Struct({}),
  });
  const { names, texts } = contractTexts([planted]);
  assert.ok(texts.every(({ where }) => where === "example::planted::get"));
  const caught = scanForLeaks(texts, SITE, names).map(({ what }) => what);
  for (const name of [
    "cookie",
    "feed_cookie_id",
    "feed_items",
    "sessionKey",
    "visit_ref_id",
    "FeedItemsPayload",
    "api_v2_feed",
    "visit_auth_info",
    "content.api.example.com",
  ]) {
    assert.ok(
      caught.some((what) => what.includes(name)),
      name
    );
  }
});

test("a bare name in a string a source holds is caught, on one line or across several, past a quote in a comment or a comment's opening in a string", () => {
  const source = [
    'call(f, { id: "feed_items" });',
    "// a `thing in a comment",
    "call(g, { query: `a\nsessionKey` });",
    'const accept = "*/*";',
    'const next = "visit_ref";',
    "/* a block comment */",
  ].join("\n");
  assert.deepEqual(
    scanForLeaks(
      literals(source).map((text) => ({ text, where: "sample" })),
      SITE,
      new Set()
    ).map(({ what }) => what),
    ["feed_items", "sessionKey", "visit_ref"]
  );
});

/** A template string, written so this file itself holds none. */
const inner = (body: string) => ["`", body, "`"].join("");

/** A template string's substitution, written so this file itself holds none. */
const sub = (code: string) => ["$", "{", code, "}"].join("");

test("a template string is read without its substitutions: the code in them is not text, and a path after one is caught", () => {
  const source = `const a = \`x ${sub("WAITS_NOTE")} y\`; const b = \`${sub("base")}/library/videos\`;`;
  assert.deepEqual(literals(source), ["x   y", " /library/videos"]);
  assert.deepEqual(
    scanForLeaks(
      literals(source).map((text) => ({ text, where: "sample" })),
      SITE,
      new Set()
    ).map(({ what }) => what),
    ["/library/videos"]
  );
});

test("a regular expression literal opens nothing: the strings after it are still read", () => {
  const source = [
    'const slug = raw.replace(/^\\/*/u, "");',
    'const quoted = /["\'`]/u.test(raw) ? "feed_items" : "";',
    "const ratio = total / count;",
    'const key = "sessionKey";',
    "/** The end. */",
    'const after = "visitRef";',
  ].join("\n");
  assert.deepEqual(literals(source), [
    "",
    "feed_items",
    "",
    "sessionKey",
    "visitRef",
  ]);
});

test("after a closing parenthesis a slash can open a pattern or divide", () => {
  assert.deepEqual(patterns("if (ok) /visit_session/u.test(text);"), [
    "visit_session",
    "visit_session",
  ]);
  assert.deepEqual(patterns("const ratio = total() / count / scale;"), []);
});

test("a host, a path or a name in a regular expression literal is caught", () => {
  const source = [
    "const VIDEO = /^https:\\/\\/api\\.example\\.app\\/v2\\/videos\\/(?<id>\\d+)$/u;",
    "const SLUG = /example\\.tv\\/videos\\/([a-z0-9-]+)/u;",
    "const COOKIE = /visit_session=([^;]+)/u;",
  ].join("\n");
  const caught = scanForLeaks(
    patterns(source).map((text) => ({ text, where: "sample" })),
    SITE,
    new Set()
  ).map(({ what }) => what);
  for (const leak of ["api.example.app", "example.tv", "visit_session"]) {
    assert.ok(
      caught.some((what) => what.includes(leak)),
      leak
    );
  }
});

test("a template nested in a substitution is read, and the strings in it", () => {
  const source = `const u = \`${sub("base")}/${sub(`kind === 'podcast' ? ${inner(`feed_items/${sub("slug")}`)} : ${inner("visitRef")}`)}\`;`;
  const caught = scanForLeaks(
    literals(source).map((text) => ({ text, where: "sample" })),
    SITE,
    new Set(["podcast"])
  ).map(({ what }) => what);
  assert.deepEqual(caught.toSorted(), ["feed_items", "visitRef"]);
});

test("nested templates keep raw escapes and leave a space for each substitution", () => {
  const nested = inner(`inner\\n${sub("'visit_ref'")}end`);
  const outer = inner(`start${sub(nested)}finish`);
  assert.deepEqual(literals(outer), [
    "start finish",
    "inner\\n end",
    "visit_ref",
  ]);
});

test("the strings inside a substitution are read on their own", () => {
  const source = `const url = \`${sub("base")}/${sub('kind === "podcast" ? "feed_items" : "visit_ref"')}\`;`;
  assert.deepEqual(
    scanForLeaks(
      literals(source).map((text) => ({ text, where: "sample" })),
      SITE,
      new Set()
    ).map(({ what }) => what),
    ["feed_items", "visit_ref"]
  );
});

test("a file that does not parse fails the scan by name", ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(path.join(tmpdir(), "leaks-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  writeFileSync(path.join(folder, "broken.ts"), "const x = {");
  assert.throws(() => sourceStrings(pathToFileURL(`${folder}/`), "src"), {
    message: "src/broken.ts does not parse",
    name: "SyntaxError",
  });
});

test("the strings a source file holds are read, and where it imports from is not", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "leaks-"));
  try {
    writeFileSync(
      path.join(folder, "sample.test.ts"),
      'import { a } from "../src/contracts.ts";\nimport "./setup.ts";\ncall(a, { id: "feed_items" });\n'
    );
    writeFileSync(
      path.join(folder, "skipped.test.ts"),
      'call(b, { id: "visit_ref" });\n'
    );
    const read = sourceStrings(pathToFileURL(`${folder}/`), "tests", [
      "tests/skipped.test.ts",
    ]);
    // The string is read as text, and the key `id` as a key: a credential's or a header's name
    // only, so it is no leak.
    assert.deepEqual(read, [
      { text: "feed_items", where: "tests/sample.test.ts" },
      { key: true, text: "id", where: "tests/sample.test.ts" },
    ]);
    writeFileSync(
      path.join(folder, "commented.test.ts"),
      "// It reads api.example.app/feed/ for the sessionKey, then posts to /api/v1/feed with the bearer.\ncall(c);\n"
    );
    const commented = sourceStrings(pathToFileURL(`${folder}/`), "tests", [
      "tests/sample.test.ts",
      "tests/skipped.test.ts",
    ]);
    assert.deepEqual(commented, [
      {
        comment: true,
        text: "// It reads api.example.app/feed/ for the sessionKey, then posts to /api/v1/feed with the bearer.",
        where: "tests/commented.test.ts",
      },
    ]);
    // A comment is read for addresses, hosts, paths and credential words, not for the names of
    // code it mentions, dotted ones included.
    assert.deepEqual(
      scanForLeaks(
        [
          {
            comment: true,
            text: "// Effect.gen keeps it; process.env.III_DISABLE_TRACE_PAYLOADS and Schema.withDecodingDefaultKey too.",
            where: "sample",
          },
        ],
        SITE,
        new Set()
      ),
      []
    );
    assert.deepEqual(
      scanForLeaks(commented, SITE, new Set()).map(({ what }) => what),
      ["api.example.app", "/api/v1/feed", "bearer", "sessionKey"]
    );
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
});

/** What the scan finds in one comment, with nothing known. */
const inComment = (text: string) =>
  scanForLeaks([{ comment: true, text, where: "sample" }], SITE, new Set()).map(
    ({ what }) => what
  );

test("a comment naming a cookie or a host is caught, in any case and on any domain a site's hosts use", () => {
  for (const [text, caught] of [
    ["// It sets VISITSESSION when it signs in.", ["VISITSESSION"]],
    ["// It reads _visit_ref from the jar.", ["_visit_ref"]],
    ["// It keeps visit_session for later reads.", ["visit_session"]],
    ["/* feedAuth goes along with each read. */", ["feedAuth"]],
    ["// remember-me keeps it signed in.", ["remember-me"]],
    ["// It asks api.feed.stream first.", ["api.feed.stream"]],
    ["// It asks Api.Example.TV first.", ["Api.Example.TV"]],
    ["// It asks edge.example.video first.", ["edge.example.video"]],
    ["// It asks cdn.example.media first.", ["cdn.example.media"]],
  ] as const) {
    assert.deepEqual(inComment(text), caught, text);
  }
  // The names of code a comment mentions are not caught: a dotted call, a camelCase or snake name
  // without a session's or a login's word, a constant with underscores, a file.
  assert.deepEqual(
    inComment(
      "// Effect.gen and Schema.is keep it; requirePersonApproval, include_podcasts, README and III_DISABLE_TRACE_PAYLOADS too."
    ),
    []
  );
});

test("an object's key written without quotes is read for a credential's, a request header's or a cookie's name", () => {
  const source = [
    "const request = {",
    "  Cookie: jar,",
    "  Referer: page,",
    "  authToken: kept,",
    "  nested: { Origin: site, accept: kind },",
    "  id: ref,",
    "  kind: ready ? one : other,",
    "};",
    `const shown = \`${sub("{ Host: there }.Host")}\`;`,
    "switch (kind) { case ready: break; }",
  ].join("\n");
  assert.deepEqual(keys(source), [
    "Cookie",
    "Referer",
    "authToken",
    "nested",
    "Origin",
    "accept",
    "id",
    "kind",
    "Host",
  ]);
  assert.deepEqual(
    scanForLeaks(
      keys(source).map((text) => ({ key: true, text, where: "sample" })),
      SITE,
      new Set()
    ).map(({ what }) => what),
    ["Cookie", "Referer", "Token", "authToken", "Origin", "accept", "Host"]
  );
});

test("a shorthand key is read as a key, the same as one with a value", () => {
  const source = "const request = { Referer, id };";
  assert.deepEqual(keys(source), ["Referer", "id"]);
  assert.deepEqual(
    scanForLeaks(
      keys(source).map((text) => ({ key: true, text, where: "sample" })),
      SITE,
      new Set()
    ),
    [{ what: "Referer", where: "sample" }]
  );
});

test("the service's own public site may be named on its own, and no other host, path, port or query", () => {
  for (const own of [
    "Open example.tv to do it there.",
    "Open EXAMPLE.TV.",
    "Open example.tv: it is there.",
    "(example.tv)",
  ]) {
    assert.deepEqual(found(own), [], own);
  }
  for (const leak of [
    "It calls example.tv/feed/items.",
    "It calls example.tv/feed.",
    "It calls example.tv:8443 first.",
    "It calls example.tv?per=1 first.",
    "It calls example.tv#x first.",
    "It calls example.tv.elsewhere.",
  ]) {
    assert.ok(found(leak).length > 0, leak);
  }
  assert.deepEqual(
    found("It calls api.example.tv, example.com and player.example.app."),
    ["api.example.tv", "example.com", "player.example.app"]
  );
});

test("an address, a path of one segment or more, and a credential word are caught", () => {
  assert.deepEqual(found("See https://example.com"), [
    "https://example.com",
    "example.com",
  ]);
  assert.deepEqual(found("It reads /feed/items for it."), ["/feed/items"]);
  assert.deepEqual(found("It posts to /graphql."), ["/graphql"]);
  assert.deepEqual(found("It reads /api/v1/feed."), ["/api/v1/feed"]);
  assert.deepEqual(found("It asks url=/library/videos."), ["/library/videos"]);
  for (const ending of [
    "It calls /api/v2/me/ first.",
    "It calls /library/video/",
  ]) {
    assert.notDeepEqual(found(ending), [], ending);
  }
  assert.deepEqual(found("It sends a bearer."), ["bearer"]);
});

test("a string naming where a module imports from is skipped, and a string holding `from '…'` is not", () => {
  const source = [
    'import { a } from "./a.ts";',
    'import manifest from "./data.json" with { type: "json" };',
    "export const refusals = {",
    `  one: { capability: "taking a video from 'Watch Later'" },`,
    '  two: { capability: "reading feed_items" },',
    "};",
    'const later = await import("./b.ts");',
    'export * from /* public */ "./c.ts";',
    'type Item = import("./d.ts").Item;',
    'const loaded = require("./e.ts");',
  ].join("\n");
  assert.deepEqual(keys(source), [
    "type",
    "one",
    "capability",
    "two",
    "capability",
  ]);
  assert.deepEqual(literals(source), [
    "json",
    "taking a video from 'Watch Later'",
    "reading feed_items",
  ]);
});

test("a service's every file under src/ and tests/ is read, in a subfolder or not TypeScript, except the ones skipped, and all of its manifest and permissions", () => {
  const root = mkdtempSync(path.join(tmpdir(), "service-"));
  try {
    for (const folder of ["src/web", "tests/fixtures", "skills"]) {
      mkdirSync(path.join(root, folder), { recursive: true });
    }
    writeFileSync(path.join(root, "README.md"), "# sample\n\nIt refuses.\n");
    writeFileSync(path.join(root, "skills/SKILL.md"), "It refuses.\n");
    // The manifest's keys iii names and the repository's own address are no leak; a key the
    // worker adds is read as an object's key is, and the values and comments as text, in the
    // permissions too. Another repository's address is caught, its name starting as this one's.
    writeFileSync(
      path.join(root, "iii.worker.yaml"),
      [
        "iii: v1",
        "description: It refuses.",
        "repo: https://github.com/JustYannicc/iii-workers",
        "homepage: https://github.com/JustYannicc/iii-workers-other",
        "config:",
        "  vhx_session: abc",
        "  api_token: xyz",
        "  Cookie: q",
        "tags:",
        "  - feed_items",
        "scripts:",
        "  start: node dist/index.js",
        'iii_engine_version: ">=0.27.0 <0.28.0"',
        "# It signs in at login.example.app.",
        "",
      ].join("\n")
    );
    writeFileSync(
      path.join(root, "iii-permissions.yaml"),
      [
        "# Reads go through /api/v2/feed with the visit cookie.",
        "version: 1",
        "rules:",
        "  - sample::feed::list",
        "",
      ].join("\n")
    );
    writeFileSync(
      path.join(root, "src/web/client.ts"),
      'const at = "feed_items";\n'
    );
    writeFileSync(
      path.join(root, "tests/fixtures/page.html"),
      "<p>api.example.app</p>\n"
    );
    writeFileSync(
      path.join(root, "tests/scan.test.ts"),
      'const planted = "visit_ref";\n'
    );
    const service = serviceTexts({
      contracts: [],
      root: pathToFileURL(`${root}/`),
      skip: ["tests/scan.test.ts"],
    });
    assert.deepEqual(service.files, [
      "src/web/client.ts",
      "tests/fixtures/page.html",
      "tests/scan.test.ts",
    ]);
    assert.deepEqual(service.read, [
      "src/web/client.ts",
      "tests/fixtures/page.html",
    ]);
    assert.deepEqual(
      scanForLeaks(service.texts, SITE, service.known).map(({ what }) => what),
      [
        "feed_items",
        "api.example.app",
        "https://github.com/JustYannicc/iii-workers-other",
        "github.com",
        "login.example.app",
        "JustYannicc",
        "feed_items",
        "vhx_session",
        "token",
        "Cookie",
        "/api/v2/feed",
        "cookie",
      ]
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
