// The rules check:public applies. Samples are assembled at run time, so this file holds none.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  allowedByMarker,
  denyRule,
  INLINE_ALLOW,
  problems,
} from "./public-patterns.ts";

const j = (...parts: string[]) => parts.join("");

const privateLines = [
  j("III_URL=ws", "://engine.", "homebox", ":49134"),
  j("see ws", "://", "buildbox", ":8080/x"),
  j("ssh", " ", "workbox"),
  j("scp ", "file deploy@", "workbox:/tmp"),
  j("curl https%3A%2F%2F", "buildbox", "%3A8080"),
  j("10.", "1.2.3"),
  j("172.", "20.1.2"),
  j("169.", "254.1.2"),
  j("192.", "168.0.10"),
  j("100.", "100.1.2"),
  j("fd12:", "3456::1"),
  j("printer", ".local"),
  j("nas", ".lan"),
  j("db", ".internal"),
  j("x.", "ts.net"),
  j("/ro", "ot/notes"),
  j("/private/var/", "folders/ab/x"),
  j("C:\\", "Users\\x"),
  j("/home/", "Alice/x"),
  j("/Users/", "bob/x"),
  j("~/", ".ssh/id_ed25519"),
  j("~/", "Desktop/x"),
  j("ghp_", "a".repeat(36)),
  j("sk-", "ant-", "b".repeat(20)),
  j("xoxb-", "1234-abcdefghij"),
  j("AKIA", "ABCDEFGHIJKLMNOP"),
  j("open; thr", "ead: Move GitHub to iii."),
  j("| Looked ", "after by |"),
  j("alice", "@", "corp", ".co"),
  j("-----BEGIN OPENSSH ", "PRIVATE KEY-----"),
  // No scheme: a bare machine and port, an address and port.
  j("III_URL=", "workbox", ":49134"),
  j("connect ", "203.0.113", ".7:8080"),
  // Keys and passwords in their other shapes.
  j("sk-", "proj-", "c".repeat(24)),
  j("Authorization: ", "Bearer ", "d".repeat(32)),
  j("eyJ", "hbGciOiJIUzI1", ".eyJ", "zdWIiOiIxMjM0", ".", "e".repeat(20)),
  j("db?user=app&", "password=", "hunter22"),
];

const publicLines = [
  "    thread: Schema.String,",
  "https://iii.dev/docs/llms.txt",
  "ws://localhost:49134",
  j("ws://127.0.0.1", ":49134"),
  "ws://<host>:49134",
  "3/4 and/or 12/04/2026",
  '"packageManager": "pnpm@12.26.0"',
  "use ssh and scp with keys",
  "~/.local/bin/tool",
  "fetch https://api.example.com/v1/users",
  // Public services on public suffixes beyond .com.
  'base_url: "https://api.nasa.gov" and https://www.ox.ac.uk and https://w3.mit.edu',
  j("jane", "@", "example.com"),
  // Import aliases, git remotes, country-code domains, version numbers, placeholders.
  'import { x } from "~/lib/x";',
  j("git clone git", "@", "github.com:iii-hq/workers.git"),
  "see https://example.co.uk/x and https://iii.de and https://docs.rs/effect",
  j("version ", "10.5", ".3.2", " and v", "10.1", ".2.3 and 10.1", ".2.3.4"),
  j("password=$", "{PASSWORD} and timeout:30000 and localhost:49134"),
];

await test("lines that point at a machine, network, person or credential are flagged", () => {
  for (const line of privateLines) {
    assert.ok(problems(line).length > 0, line);
  }
});

await test("ordinary lines pass", () => {
  for (const line of publicLines) {
    assert.deepEqual(problems(line), [], line);
  }
});

await test("the local deny list adds literals and regexes", () => {
  const extra = [denyRule("myhost"), denyRule("/secret-\\d+/u")];
  assert.ok(problems("connect to MyHost now", extra).length > 0);
  assert.ok(problems("secret-42", extra).length > 0);
  assert.deepEqual(problems("nothing here", extra), []);
});

await test("an allow marker covers exactly one line: its own, or with allow-next-line the next", () => {
  const flagged = j("ssh", " ", "workbox");
  const own = [`${flagged} // check-public: allow test data`, flagged];
  assert.equal(allowedByMarker(own, 0), true);
  assert.equal(allowedByMarker(own, 1), false);
  const next = ["// check-public: allow-next-line test data", flagged, flagged];
  assert.equal(allowedByMarker(next, 1), true);
  assert.equal(allowedByMarker(next, 2), false);
});

await test("an inline allow needs a reason", () => {
  assert.ok(
    INLINE_ALLOW.test("x // check-public: allow an SSRF guard's range")
  );
  assert.ok(!INLINE_ALLOW.test("x // check-public: allow"));
});
