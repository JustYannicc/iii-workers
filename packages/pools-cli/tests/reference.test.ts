import { randomUUID } from "node:crypto";

import { expect, it } from "vitest";

import { run } from "../src/cli.ts";
import { fixture } from "./fixture.ts";

const key = ["key", "--url", "https://example.com"];
const flag = "--show-reference";
const first = "ab123456-789a-4bcd-8901-23456789abcd";
const second = "ab123456-789a-4bcd-8902-23456789abcd";
const result = (
  secret: string,
  credential: string | { id: string } | null | undefined
) => Response.json({ key: secret, expiresAt: 895_000, credential });

it("shows the full, current reference only on request and saves neither key nor ID", async () => {
  const f = fixture();
  await f.signed();
  const saved = await f.rt.vault.getPassword();
  const replacement = randomUUID();
  f.replies.push(result(f.modelKey, first), result(replacement, second));
  await run(f.rt, [...key, "--static", flag]);
  await run(f.rt, ["rotate", "--static", flag]);
  expect(f.notes).toEqual([first, second]);
  expect(f.output).toEqual([f.modelKey, replacement]);
  expect(await f.rt.vault.getPassword()).toBe(saved);
  expect(
    await Promise.all(f.requests.map(async (r) => await r.json()))
  ).toEqual([
    { kind: "static", includeCredential: true },
    { kind: "static", includeCredential: true },
  ]);
  await expect(run(f.rt, ["rotate", "--static", flag])).rejects.toThrow(
    "may have succeeded"
  );
  expect(f.notes).toEqual([first, second]);
  expect(f.output).toEqual([f.modelKey, replacement]);
  expect(f.requests).toHaveLength(3);
});

it("does not request or show references by default or with redirected or combined streams", async () => {
  const f = fixture();
  await f.signed();
  f.replies.push(
    result(f.modelKey, first),
    result(f.modelKey, first),
    f.issued()
  );
  await run(f.rt, key);
  await run({ ...f.rt, stderrTTY: false }, [...key, flag]);
  const combined = { ...f.rt, stderrTTY: false, tell: f.rt.writeKey };
  await run(combined, ["rotate", "--static", flag]);
  expect(f.output).toEqual([f.modelKey, f.modelKey, f.modelKey]);
  expect(f.notes).toEqual([]);
  expect(
    await Promise.all(f.requests.map(async (r) => await r.json()))
  ).toEqual([{ kind: "short" }, { kind: "short" }, { kind: "static" }]);
});

it("delivers a valid key once even if the reference is missing, malformed or echoes a secret", async () => {
  const f = fixture();
  await f.signed();
  const invalid = [
    undefined,
    null,
    { id: first },
    `${first}\n`,
    "partial",
    first.toUpperCase(),
    f.modelKey,
    f.session,
  ];
  for (const credential of invalid) {
    f.replies.push(result(f.modelKey, credential));
  }
  await Promise.all(
    invalid.map(async () => {
      await run(f.rt, [...key, flag]);
    })
  );
  expect(f.output).toEqual(invalid.map(() => f.modelKey));
  expect(f.notes).toEqual(
    invalid.map(
      () => "Key issued. Reference unavailable. Do not guess the key ID."
    )
  );
  expect(
    await Promise.all(f.requests.map(async (r) => await r.json()))
  ).toEqual(invalid.map(() => ({ kind: "short", includeCredential: true })));
});

it("keeps malformed key replies and their references out of both streams", async () => {
  const f = fixture();
  await f.signed();
  f.replies.push(result(f.session, first), result("invalid", second));
  await Promise.all(
    [
      [...key, flag],
      ["rotate", "--static", flag],
    ].map(async (args) => {
      await expect(run(f.rt, args)).rejects.toThrow("may have succeeded");
    })
  );
  expect(f.output).toEqual([]);
  expect(f.notes).toEqual([]);
  expect(f.requests).toHaveLength(2);
});

it("requires a credential pipe and refuses reference flags on unrelated commands", async () => {
  const f = fixture();
  await f.signed();
  await expect(run({ ...f.rt, tty: true }, [...key, flag])).rejects.toThrow(
    "terminal"
  );
  await Promise.all(
    [
      ["rotate"],
      ["doctor"],
      ["logout"],
      ["tools", "upload"],
      [...key, flag],
    ].map(async (args) => {
      await expect(run(f.rt, [...args, flag])).rejects.toThrow();
    })
  );
  expect(f.requests).toHaveLength(0);
});
