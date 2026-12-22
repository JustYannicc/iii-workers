import { readdirSync } from "node:fs";

import { Schema } from "effect";
import { expect, it } from "vitest";

import { callbackCode } from "../src/admin-loopback.ts";
import { run } from "../src/cli.ts";
import { adminFixture } from "./admin-fixture.ts";

const keys = ["admin", "keys"];
const empty = () => Response.json({ keys: [], next: null });
const endpoint = (r: Request) => new URL(r.url).pathname;
const paths = [
  "/access/v1/admin/start",
  "/access/v1/admin/complete",
  "/access/v1/logout",
];

it("uses ephemeral loopback, a fresh verifier and memory-only admin session per command", async () => {
  const f = adminFixture();
  await f.signed();
  const saved = await f.rt.vault.getPassword();
  f.replies.push(empty(), empty());
  await run(f.rt, keys);
  await run(f.rt, keys);
  expect(f.adminRequests.map(endpoint)).toEqual([...paths, ...paths]);
  const [start, complete, logout] = f.adminRequests;
  expect(start?.headers.has("authorization")).toBe(false);
  expect(complete?.headers.has("authorization")).toBe(false);
  expect(logout?.headers.get("authorization")).toBe(`Bearer ${f.sessions[0]}`);
  const input = Schema.decodeUnknownSync(
    Schema.Struct({ redirectUri: Schema.String, codeChallenge: Schema.String }),
    { onExcessProperty: "error" }
  )(await start?.json());
  expect(input.redirectUri).toMatch(
    /^http:\/\/127\.0\.0\.1:\d{4,5}\/callback$/u
  );
  expect(input.codeChallenge).toMatch(/^[\w-]{43}$/u);
  expect(f.sessions).toHaveLength(2);
  expect(f.warnings).toHaveLength(2);
  expect(f.warnings[0]).toContain("Never share the callback address");
  expect(new Set(f.secrets).size).toBe(10);
  expect(f.notes).toEqual(["No active keys.", "No active keys."]);
  expect(f.output).toEqual([]);
  expect(await f.rt.vault.getPassword()).toBe(saved);
  expect(readdirSync(f.home)).toEqual([]);
  const visible = JSON.stringify([
    keys,
    f.notes,
    f.output,
    f.launchTargets,
    f.warnings,
    f.adminRequests.map((r) => r.url),
    saved,
  ]);
  expect(f.secrets.some((s) => visible.includes(s))).toBe(false);
  expect(
    f.adminRequests.every(
      (r) =>
        r.method === "POST" && r.redirect === "error" && r.cache === "no-store"
    )
  ).toBe(true);
});

it("ignores unrelated paths, methods and bad state, then consumes one matching callback", async () => {
  const f = adminFixture();
  f.replies.push(empty());
  const pages: string[] = [];
  const statuses: number[] = [];
  const send = async (url: URL, method = "GET") => {
    const res = await fetch(url, { method });
    statuses.push(res.status);
    pages.push(await res.text());
  };

  const openBrowser = async (address: string) => {
    const target = await f.redirect(address);
    const bad = new URL(target);
    bad.searchParams.set("state", "different");
    await send(new URL("/other", target));
    await send(target, "POST");
    await send(bad);
    await send(target);
    await send(target);
  };
  await run({ ...f.rt, openBrowser }, [
    ...keys,
    "--url",
    "https://example.com",
  ]);
  expect(statuses).toEqual([404, 400, 400, 200, 400]);
  expect(pages[2]).toContain("state mismatch");
  expect(f.secrets.some((s) => pages.join(" ").includes(s))).toBe(false);
  expect(f.adminRequests.map(endpoint)).toEqual(paths);
  expect(await f.rt.vault.getPassword()).toBeNull();
  await expect(fetch(f.launchTargets[0] ?? "")).rejects.toThrow();
});

it("rejects non-loopback peers before accepting a callback", () => {
  expect(() =>
    callbackCode("192.0.2.1", "/callback?state=a&code=test", "a")
  ).toThrow("loopback");
});

it.each(["error", "missing", "duplicate"])(
  "stops on a matching callback with %s and never redeems it",
  async (reason) => {
    const f = adminFixture();
    await f.signed();
    const openBrowser = async (address: string) => {
      const target = await f.redirect(address);
      if (reason === "error") {
        target.searchParams.set("error", "access_denied");
      }
      if (reason === "missing") {
        target.searchParams.delete("code");
      }
      if (reason === "duplicate") {
        target.searchParams.append("code", "again");
      }
      const res = await fetch(target);
      await res.text();
    };
    await expect(run({ ...f.rt, openBrowser }, keys)).rejects.toThrow(
      /not completed|Invalid administrator/u
    );
    expect(f.adminRequests.map(endpoint)).toEqual(paths.slice(0, 1));
    expect(f.requests).toEqual([]);
    expect(f.notes).toEqual([]);
  }
);

it("closes the listener on a browser timeout without exchanging the code", async () => {
  const f = adminFixture({ lifetime: 1 });
  await f.signed();
  const openBrowser = async (address: string) => {
    await f.redirect(address);
  };
  await expect(run({ ...f.rt, openBrowser }, keys)).rejects.toThrow(
    "timed out"
  );
  expect(f.adminRequests.map(endpoint)).toEqual(paths.slice(0, 1));
  await expect(fetch(f.launchTargets[0] ?? "")).rejects.toThrow();
});

it.each([
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "nonce",
  "scope",
])("refuses a changed %s before opening the browser", async (field) => {
  const f = adminFixture({
    transform: (url) => {
      url.searchParams.set(field, "unexpected");
    },
  });
  await f.signed();
  await expect(run(f.rt, keys)).rejects.toThrow("Unexpected");
  expect(f.launchTargets).toEqual([]);
  expect(f.requests).toEqual([]);
});

it("never falls back to device sign-in on a missing admin route", async () => {
  const f = adminFixture({ startReply: new Response(null, { status: 404 }) });
  await f.signed();
  await expect(run(f.rt, keys)).rejects.toThrow("route unavailable");
  expect(f.adminRequests.map(endpoint)).toEqual(paths.slice(0, 1));
  expect(f.requests).toEqual([]);
});

it.each([
  [
    null,
    "0",
    /route unavailable.*No administrator session was issued.*Never resubmit/u,
  ],
  [
    new Uint8Array(),
    "0",
    /route unavailable.*No administrator session was issued.*Never resubmit/u,
  ],
  [new Uint8Array([32]), "0", /unconfirmed.*Never resubmit/u],
  [null, "1", /unconfirmed.*Never resubmit/u],
  ["", "0", /unconfirmed.*Never resubmit/u],
] as const)(
  "requires the empty managed 404 on administrator completion (%#)",
  async (body, length, warning) => {
    const f = adminFixture({
      completeReply: new Response(body, {
        status: 404,
        headers: { "content-length": length },
      }),
    });
    await f.signed();
    await expect(run(f.rt, keys)).rejects.toThrow(warning);
    expect(f.adminRequests.map(endpoint)).toEqual(paths.slice(0, 2));
    expect(f.requests).toEqual([]);
    expect(f.notes).toEqual([]);
  }
);

it.each([
  { status: 400, error: "expired_token", message: "expired" },
  { status: 400, error: "access_denied", message: "denied" },
  { status: 502, error: "outcome_unknown", message: "unconfirmed" },
])(
  "never replays the authorization code after $error",
  async ({ status, error, message }) => {
    const f = adminFixture({
      completeReply: Response.json({ error }, { status }),
    });
    await f.signed();
    await expect(run(f.rt, keys)).rejects.toThrow(message);
    expect(f.adminRequests.map(endpoint)).toEqual(paths.slice(0, 2));
    expect(f.requests).toEqual([]);
    expect(f.notes).toEqual([]);
  }
);

it("reports a failed logout without hiding an unconfirmed action", async () => {
  const f = adminFixture();
  await f.signed();
  f.errors.push(new Response(null, { status: 503 }));
  f.replies.push(new Response(null, { status: 502 }));
  await expect(
    run(f.rt, ["admin", "revoke", "ab123456-789a-4bcd-8901-23456789abcd"])
  ).rejects.toThrow("revocation unconfirmed");
  expect(f.notes.join(" ")).toContain("logout unconfirmed");
  expect(f.requests).toHaveLength(1);
  expect(f.adminRequests.map(endpoint)).toEqual(paths);
});

it.each([
  [
    400,
    '{"error":"invalid_request"}',
    /No administrator session was issued.*Never resubmit/u,
  ],
  [
    400,
    '{"error":"access_denied","error":"expired_token"}',
    /unconfirmed.*Never resubmit/u,
  ],
  [400, '{"error":"authorization_pending"}', /unconfirmed.*Never resubmit/u],
  [
    503,
    '{"error":"managed_unavailable"}',
    /unconfirmed.*may have succeeded.*Never resubmit/u,
  ],
  [
    200,
    `{"session":"other","session":"${"x".repeat(43)}","expiresAt":900000}`,
    /unconfirmed.*Never resubmit/u,
  ],
] as const)(
  "never reuses a code or starts a command after failed completion (%#)",
  async (status, body, warning) => {
    const f = adminFixture({
      completeReply: new Response(body, {
        status,
        headers: { "content-type": "application/json" },
      }),
    });
    await f.signed();
    const attempt = run(f.rt, keys);
    await expect(attempt).rejects.toThrow(warning);
    expect(f.adminRequests.map(endpoint)).toEqual(paths.slice(0, 2));
    expect(f.requests).toEqual([]);
    expect(f.notes).toEqual([]);
    expect(f.output).toEqual([]);
  }
);

it.each([
  [401, '{"error":"access_denied"}', "logout refused"],
  [503, '{"error":"managed_unavailable"}', "logout unconfirmed"],
  [200, '{"revoked":false,"revoked":true}', "logout unconfirmed"],
] as const)(
  "separates command results from administrator cleanup (%#)",
  async (status, body, warning) => {
    await Promise.all(
      [true, false].map(async (completed) => {
        const f = adminFixture();
        await f.signed();
        f.errors.push(
          new Response(body, {
            status,
            headers: { "content-type": "application/json" },
          })
        );
        f.replies.push(
          completed ? empty() : new Response(null, { status: 502 })
        );
        const attempt = run(f.rt, keys);
        await expect(attempt).rejects.toThrow(
          completed ? "command completed" : "Gateway unreachable"
        );
        expect(f.notes.join(" ")).toContain(warning);
        expect(f.notes.join(" ")).toContain("Do not repeat the command");
        expect(f.adminRequests.map(endpoint)).toEqual(paths);
        expect(f.requests).toHaveLength(1);
        expect(f.secrets.some((s) => f.notes.join(" ").includes(s))).toBe(
          false
        );
        expect(await f.rt.vault.getPassword()).toContain(f.session);
      })
    );
  }
);
