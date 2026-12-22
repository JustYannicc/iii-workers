import { randomUUID } from "node:crypto";

import { expect, it } from "vitest";

import { run } from "../src/cli.ts";
import { adminFixture as fixture } from "./admin-fixture.ts";

const list = ["admin", "keys"];
const id = randomUUID();
const revoke = ["admin", "revoke", id];
const row = () => ({
  kind: "static",
  credential: randomUUID(),
  expiresAt: 86_400_000,
});

it("reads complete pages under one session and revokes only the selected reference", async () => {
  const f = fixture();
  await f.signed();
  const keys = Array.from({ length: 64 }, row);
  f.replies.push(
    Response.json({ keys, next: 64 }),
    Response.json({ keys: [{ ...row(), credential: id }], next: null }),
    Response.json({ revoked: true })
  );
  await run(f.rt, list);
  expect(f.notes.join("\n")).toContain(id);
  expect(f.notes.join("\n")).toContain("static");
  expect(f.notes.join("\n")).toContain("1970-01-02");
  await run(f.rt, revoke);
  expect(f.requests.map((r) => new URL(r.url).pathname)).toEqual([
    "/access/v1/keys/list",
    "/access/v1/keys/list",
    "/access/v1/keys/revoke",
  ]);
  expect(
    await Promise.all(f.requests.map(async (r) => await r.json()))
  ).toEqual([{ offset: 0 }, { offset: 64 }, { credential: id }]);
  expect(
    f.requests.every(
      (r, i) =>
        r.method === "POST" &&
        r.headers.get("authorization") ===
          `Bearer ${f.sessions[i === 2 ? 1 : 0]}` &&
        r.redirect === "error" &&
        r.cache === "no-store"
    )
  ).toBe(true);
  expect(f.notes.at(-1)).toBe("Key revoked.");
  expect(f.notes.join("\n")).not.toContain(f.session);
  expect(f.output).toEqual([]);
});

it("never prints a partial list, extra fields or a reflected session", async () => {
  const f = fixture();
  await f.signed();
  const page = Array.from({ length: 64 }, row);
  f.replies.push(
    Response.json({ keys: page, next: 64 }),
    Response.json({ keys: [page[0]], next: null }),
    Response.json({ keys: [{ ...row(), credential: f.session }], next: null }),
    Response.json({ keys: [{ ...row(), key: f.modelKey }], next: null }),
    Response.json({ keys: [row()], next: 1 }),
    Response.json({ keys: [{ ...row(), kind: "session" }], next: null })
  );
  await expect(run(f.rt, list)).rejects.toThrow(
    "pools admin keys --url <same-origin> again"
  );
  await expect(run(f.rt, list)).rejects.toThrow("Unexpected");
  await expect(run(f.rt, list)).rejects.toThrow("Unexpected");
  await expect(run(f.rt, list)).rejects.toThrow("Unexpected");
  await expect(run(f.rt, list)).rejects.toThrow("Unexpected");
  expect(f.notes).toEqual([]);
  expect(f.output).toEqual([]);
});

it("refuses ambiguous targets and redirected listings before sending anything", async () => {
  const f = fixture();
  await f.signed();
  await expect(run(f.rt, ["admin", "revoke", id.slice(-8)])).rejects.toThrow(
    "UUID"
  );
  await expect(run(f.rt, ["admin", "revoke", f.session])).rejects.toThrow(
    "UUID"
  );
  await expect(run(f.rt, [...revoke, "extra"])).rejects.toThrow();
  await expect(run(f.rt, [...list, id])).rejects.toThrow();
  await expect(run({ ...f.rt, stderrTTY: false }, list)).rejects.toThrow(
    "terminal"
  );
  expect(f.requests).toEqual([]);
  expect(f.notes).toEqual([]);
  expect(f.output).toEqual([]);
});

it.each([
  { status: 401, message: "unconfirmed" },
  { status: 403, message: "unconfirmed" },
  { status: 404, message: "unconfirmed" },
  { status: 429, message: "unconfirmed" },
  { status: 503, message: "unconfirmed" },
  { status: 502, message: "unconfirmed" },
  { status: 200, message: "unconfirmed" },
  { status: 202, message: "unconfirmed" },
])(
  "stops on HTTP $status without replay or server detail",
  async ({ status, message }) => {
    const f = fixture();
    await f.signed();
    f.replies.push(
      Response.json(
        { revoked: true, detail: f.session, error: "key_missing" },
        { status }
      ),
      Response.json({ revoked: true })
    );
    const outcome = run(f.rt, revoke);
    await expect(outcome).rejects.toThrow(message);
    await expect(outcome).rejects.not.toThrow(f.session);
    expect(f.requests).toHaveLength(1);
    expect(f.notes).toEqual([]);
    expect(f.output).toEqual([]);
  }
);

it.each([
  [401, "access_denied", "fresh"],
  [403, "access_denied", "denied"],
  [404, "key_missing", "not found"],
  [429, "rate_limited", "Rate limited"],
] as const)(
  "reports an exact key refusal on HTTP %i",
  async (status, error, message) => {
    const f = fixture();
    await f.signed();
    f.replies.push(Response.json({ error }, { status }));
    await expect(run(f.rt, revoke)).rejects.toThrow(message);
    expect(f.requests).toHaveLength(1);
  }
);

it("treats a lost revoke reply as unknown without echoing the request or retrying", async () => {
  const f = fixture();
  await f.signed();
  const outcome = run(f.rt, revoke);
  await expect(outcome).rejects.toThrow("pools admin keys --url <same-origin>");
  await expect(outcome).rejects.not.toThrow(f.session);
  expect(f.requests).toHaveLength(1);
  expect(f.notes).toEqual([]);
  expect(f.output).toEqual([]);
});
