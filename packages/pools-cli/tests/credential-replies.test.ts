import assert from "node:assert/strict";

import { expect, it, vi } from "vitest";

import { run } from "../src/cli.ts";
import { credentialWrite } from "../src/credential-reply.ts";
import { fixture } from "./fixture.ts";

const origin = "https://example.com";
const login = ["login", "--url", origin];
const key = ["key", "--url", origin];
const json = "application/json";
const raw = (
  body: string | Uint8Array<ArrayBuffer>,
  status = 200,
  type = json
) => new Response(body, { status, headers: { "content-type": type } });

it.each([
  [key, 401, "access_denied", "No key was issued"],
  [key, 429, "too_many_keys", "No key was issued"],
  [["doctor"], 429, "rate_limited", "No key was issued"],
  [["rotate"], 400, "invalid_request", "No keys were rotated"],
  [["rotate", "--static"], 413, "request_too_large", "No keys were rotated"],
  [["logout"], 401, "access_denied", "Logout refused"],
  [["logout"], 400, "invalid_request", "Logout refused"],
] as const)(
  "names only the refused operation (%#)",
  async (args, status, error, message) => {
    const f = fixture();
    await f.signed();
    f.replies.push(Response.json({ error }, { status }), f.issued());
    await expect(run(f.rt, [...args])).rejects.toThrow(message);
    expect(f.requests).toHaveLength(1);
    expect(await f.rt.vault.getPassword()).toContain(f.session);
    expect(f.output).toEqual([]);
    expect(f.notes).toEqual([]);
  }
);

const denied = '{"error":"access_denied"}';
it.each([
  [401, denied, "text/plain"],
  [401, `\uFEFF${denied}`, json],
  [401, ` ${denied}`, json],
  [401, denied.slice(0, -1), json],
  [401, '{"error":"other","error":"access_denied"}', json],
  [401, '{"error":"access_denied","detail":"private-detail"}', json],
  [401, denied.padEnd(16_385), json],
  [403, denied, json],
  [429, denied, json],
  [400, '{"error":"slow_down"}', json],
  [503, '{"error":"managed_unavailable"}', json],
  [503, '{"error":"unavailable"}', json],
  [302, denied, json],
] as const)(
  "never infers a rotation refusal from an ambiguous response (%#)",
  async (status, body, type) => {
    const f = fixture();
    await f.signed();
    f.replies.push(raw(body, status, type));
    const attempt = run(f.rt, ["rotate"]);
    await expect(attempt).rejects.toThrow("may have succeeded");
    await expect(attempt).rejects.not.toThrow("private-detail");
    expect(f.requests).toHaveLength(1);
    expect(f.output).toEqual([]);
    expect(f.notes).toEqual([]);
  }
);

it("does not deliver an ambiguous key or reference", async () => {
  const f = fixture();
  await f.signed();
  const value = JSON.stringify({ key: f.modelKey, expiresAt: 900_000 });
  const badLength = raw(value);
  badLength.headers.set("content-length", String(value.length + 1));
  const failures = [
    badLength,
    new Response(null, { status: 404, headers: { "content-length": "0" } }),
    raw(value, 201),
    raw(value, 200, "text/plain"),
    raw(value.replace("{", '{"key":"duplicate",')),
    raw(value.replace("}", ',"expiresAt":900000}')),
    raw(value.replace("}", ',"credential":null,"credential":null}')),
    raw(value.replace("}", ',"extra":true}')),
    raw(value.replace("}", ',"expiresAt":1}')),
    raw(`\uFEFF${value}`),
    raw(new Uint8Array([...Buffer.from(value), 255])),
  ];
  await Promise.all(
    failures.map(async (reply) => {
      f.replies.push(reply);
      const attempt = run(f.rt, [...key, "--show-reference"]);
      await expect(attempt).rejects.toThrow("may have succeeded");
      await expect(attempt).rejects.not.toThrow(f.modelKey);
    })
  );
  expect(f.requests).toHaveLength(failures.length);
  expect(f.output).toEqual([]);
  expect(f.notes).toEqual([]);
});

const interrupted = (body: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Buffer.from(body));
    },
    pull(controller) {
      controller.error(new Error("private-detail"));
    },
  });

it("requires a complete logout reply before deleting the saved member session", async () => {
  await Promise.all(
    [
      new Response(interrupted('{"revoked":true}'), {
        headers: { "content-type": json },
      }),
      raw('{"revoked":false,"revoked":true}'),
      raw('{"revoked":true,"extra":true}'),
      raw('{"error":"too_many_keys"}', 429),
      raw('{"error":"managed_unavailable"}', 503),
    ].map(async (reply) => {
      const f = fixture();
      await f.signed();
      f.replies.push(reply);
      const attempt = run(f.rt, ["logout"]);
      await expect(attempt).rejects.toThrow("may have succeeded");
      await expect(attempt).rejects.not.toThrow(f.session);
      expect(await f.rt.vault.getPassword()).toContain(f.session);
      expect(f.notes).toEqual([]);
    })
  );
});

it.each(["expired_token", "access_denied", "invalid_request"])(
  "stops at an exact %s with a one-use warning",
  async (code) => {
    const f = fixture();
    f.replies.push(
      Response.json(f.start),
      Response.json({ error: code }, { status: 400 }),
      Response.json(f.grant)
    );
    await expect(run(f.rt, login)).rejects.toThrow(
      /No member session was issued.*Never reuse/u
    );
    expect(f.requests).toHaveLength(2);
    expect(await f.rt.vault.getPassword()).toBeNull();
  }
);

const gatewayBackoff = '{"source":"gateway","error":"slow_down"}';

it("adds five seconds to the login polling interval for each gateway and writer slow_down", async () => {
  const f = fixture();
  f.replies.push(
    Response.json(f.start),
    raw(gatewayBackoff, 400),
    raw('{"error":"slow_down"}', 400),
    Response.json(f.grant)
  );
  await run(f.rt, login);
  expect(f.delays).toEqual([2000, 7000, 12_000]);
  expect(await f.rt.vault.getPassword()).toBe(
    JSON.stringify({ origin, ...f.grant })
  );
});

it.each(["complete", "issue", "rotate", "logout"] as const)(
  "treats gateway slow_down on another route (%s) as uncertain",
  async (route) => {
    const f = fixture();
    f.replies.push(raw(gatewayBackoff, 400));
    await expect(credentialWrite(f.rt, origin, route, {})).rejects.toThrow(
      "may have succeeded"
    );
  }
);

it.each([
  [
    "a damaged stream",
    new Response(interrupted(gatewayBackoff), {
      status: 400,
      headers: { "content-type": json },
    }),
  ],
  ["another status", raw(gatewayBackoff, 429)],
  ["another media type", raw(gatewayBackoff, 400, "text/plain")],
  ["another key order", raw('{"error":"slow_down","source":"gateway"}', 400)],
  [
    "an extra field",
    raw('{"source":"gateway","error":"slow_down","extra":true}', 400),
  ],
  ["another source", raw('{"source":"writer","error":"slow_down"}', 400)],
  [
    "another error",
    raw('{"source":"gateway","error":"authorization_pending"}', 400),
  ],
  [
    "duplicate fields",
    raw('{"source":"gateway","source":"gateway","error":"slow_down"}', 400),
  ],
  ["truncated bytes", raw(gatewayBackoff.slice(0, -1), 400)],
  [
    "a redirect",
    Object.defineProperty(raw(gatewayBackoff, 400), "redirected", {
      value: true,
    }),
  ],
] as const)(
  "treats a gateway poll reply with %s as uncertain",
  async (_, reply) => {
    const f = fixture();
    f.replies.push(Response.json(f.start), reply, Response.json(f.grant));
    await expect(run(f.rt, login)).rejects.toThrow("may have succeeded");
    expect(f.requests).toHaveLength(2);
  }
);

it("treats a late gateway slow_down as uncertain", async () => {
  const f = fixture();
  f.replies.push(raw(gatewayBackoff, 400));
  vi.useFakeTimers({ toFake: ["performance"] });
  try {
    const request: typeof fetch = async (url, init) => {
      const reply = await f.rt.request(url, init);
      vi.advanceTimersByTime(10_001);
      return reply;
    };
    await expect(
      credentialWrite({ ...f.rt, request }, origin, "poll", {})
    ).rejects.toThrow("may have succeeded");
  } finally {
    vi.useRealTimers();
  }
});

it("does not poll again or save a session after an ambiguous device reply", async () => {
  const sample = fixture();
  await Promise.all(
    [
      raw('{"error":"access_denied","error":"authorization_pending"}', 400),
      raw('{"error":"slow_down","extra":true}', 400),
      raw('{"error":"managed_unavailable"}', 503),
      raw(JSON.stringify(sample.grant).replace("{", '{"session":"other",')),
      "reflected",
      Response.json({ ...sample.grant, expiresAt: 0 }),
      Response.json({ ...sample.grant, expiresAt: Number.MAX_SAFE_INTEGER }),
    ].map(async (reply) => {
      const f = fixture();
      f.replies.push(
        Response.json(f.start),
        reply instanceof Response
          ? reply
          : Response.json({ ...f.grant, session: f.deviceCode })
      );
      const attempt = run(f.rt, login);
      await expect(attempt).rejects.toThrow(/may have succeeded.*Never reuse/u);
      await expect(attempt).rejects.not.toThrow(f.deviceCode);
      expect(f.requests).toHaveLength(2);
      expect(await f.rt.vault.getPassword()).toBeNull();
    })
  );
});

it.each([200, 401])(
  "ignores a late HTTP %i even before the timeout callback runs",
  async (status) => {
    const f = fixture();
    await f.signed();
    f.replies.push(status === 200 ? f.issued() : raw(denied, status));
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      const request: typeof fetch = async (url, init) => {
        const reply = await f.rt.request(url, init);
        vi.advanceTimersByTime(10_000);
        return reply;
      };
      await assert.rejects(
        run({ ...f.rt, request }, key),
        /may have succeeded/u
      );
      expect(f.requests).toHaveLength(1);
      expect(f.output).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  }
);

it.each([
  [401, denied, /keychain.*Logout refused/iu],
  [503, '{"error":"managed_unavailable"}', /keychain.*unconfirmed/iu],
] as const)(
  "reports keychain failure separately from logout (HTTP %i)",
  async (status, body, warning) => {
    const f = fixture();
    const vault = {
      ...f.rt.vault,
      getPassword: async () => {
        if ((await f.rt.vault.getPassword()) !== null) {
          throw new Error(f.session);
        }
        return null;
      },
    };
    f.replies.push(
      Response.json(f.start),
      Response.json(f.grant),
      raw(body, status)
    );
    const attempt = run({ ...f.rt, vault }, login);
    await expect(attempt).rejects.toThrow(warning);
    await expect(attempt).rejects.not.toThrow(f.session);
    expect(f.requests).toHaveLength(3);
    expect(await f.rt.vault.getPassword()).toContain(f.session);
  }
);
