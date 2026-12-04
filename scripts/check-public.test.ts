// The rules check:public applies. Samples are assembled at run time, so this file holds none.
import assert from "node:assert/strict";
import { test } from "node:test";

import { denyRule, INLINE_ALLOW, problems } from "./public-patterns.ts";

const j = (...parts: string[]) => parts.join("");

const privateLines = [
  j("III_URL=ws", "://engine.", "homebox:49134"),
  j("see ws", "://", "buildbox:8080/x"),
  j("ssh", " ", "workbox"),
  j("scp ", "file deploy@", "workbox:/tmp"),
  j("curl https%3A%2F%2F", "buildbox%3A8080"),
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
  j("alice", "@", "corp", ".co"),
  j("-----BEGIN OPENSSH ", "PRIVATE KEY-----"),
];

const publicLines = [
  "https://iii.dev/docs/llms.txt",
  "ws://localhost:49134",
  j("ws://127.0.0.1", ":49134"),
  "ws://<host>:49134",
  "3/4 and/or 12/04/2026",
  '"packageManager": "pnpm@12.26.0"',
  "use ssh and scp with keys",
  "~/.local/bin/tool",
  "fetch https://api.example.com/v1/users",
  j("jane", "@", "example.com"),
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

await test("an inline allow needs a reason", () => {
  assert.ok(
    INLINE_ALLOW.test("x // check-public: allow an SSRF guard's range")
  );
  assert.ok(!INLINE_ALLOW.test("x // check-public: allow"));
});
