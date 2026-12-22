import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request, IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";

import { expect, it } from "vitest";

import { authorization } from "../src/admin.ts";
import { browserLaunch } from "../src/browser.ts";
import { run } from "../src/cli.ts";
import { adminFixture as fixture } from "./admin-fixture.ts";

const claude = {
  endpoint: "https://claude.ai/oauth/authorize",
  client: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
  redirect: "http://localhost:54545/callback",
  fixed: {
    scope:
      "org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload",
    code: "true",
  },
};
const codex = {
  endpoint: "https://auth.openai.com/oauth/authorize",
  client: "app_EMoamEEZ73f0CkXaXp7hrann",
  redirect: "http://localhost:1455/auth/callback",
  fixed: {
    scope: "openid email profile offline_access",
    prompt: "login",
    id_token_add_organizations: "true",
    codex_cli_simplified_flow: "true",
  },
};
const attempt = (provider: typeof claude | typeof codex = claude) => {
  const state = randomBytes(32).toString("hex");
  const code = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    ...provider.fixed,
    state,
    redirect_uri: provider.redirect,
    client_id: provider.client,
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: randomBytes(32).toString("base64url"),
  });
  const url = `${provider.endpoint}?${params.toString()}`;
  const callback = `${provider.redirect}?${new URLSearchParams({ code, state }).toString()}`;
  return { state, code, url, callback };
};
const send = async (address: string, host?: string) => {
  const url = new URL(address);
  const req = request({
    host: "127.0.0.1",
    port: url.port,
    path: url.pathname + url.search,
    headers: { host: host ?? url.host },
  });
  const response: Promise<unknown[]> = once(req, "response");
  req.end();
  const [result]: unknown[] = await response;
  if (!(result instanceof IncomingMessage)) {
    throw new TypeError("Missing response");
  }
  const body = await text(result);
  return { status: result.statusCode, body };
};
const login = ["sign-in", "slot-a"];

it("passes the authorization URL only through browser launcher stdin", () => {
  const { url, state } = attempt();
  for (const platform of ["linux", "darwin"] as const) {
    const { file, args, options } = browserLaunch(platform, url);
    const { input, ...rest } = options;
    expect(input).toBe(url);
    expect(JSON.stringify({ file, args, rest })).not.toContain(state);
    expect(rest.stdio).toEqual(["pipe", "ignore", "ignore"]);
    expect(rest.shell).toBeUndefined();
  }
});

it("starts renewal from scratch and keeps both callbacks out of diagnostics", async () => {
  const f = fixture();
  await f.signed();
  const first = attempt();
  const renewal = attempt();
  const statuses: (number | undefined)[] = [];
  const signIn = async (pending: typeof first) => {
    f.replies.push(
      Response.json({ url: pending.url }),
      Response.json({ connected: true })
    );
    const openBrowser = async (url: string) => {
      expect(url).toBe(pending.url);
      if (pending === renewal) {
        const stale = await send(first.callback);
        statuses.push(stale.status);
      }
      const reply = await send(pending.callback);
      statuses.push(reply.status);
    };
    await run(f.browser(openBrowser), login);
  };
  await signIn(first);
  await signIn(renewal);
  expect(statuses).toEqual([200, 400, 200]);
  expect(f.requests).toHaveLength(4);
  expect(await f.requests[3]?.json()).toEqual({
    account: "slot-a",
    callback: renewal.callback,
  });
  expect(f.output).toEqual([]);
  expect(f.notes).toEqual(["Account connected.", "Account connected."]);
});

it.each([codex, claude])(
  "binds a single callback to the starting session at $endpoint",
  async (provider) => {
    const f = fixture();
    await f.signed();
    const pending = attempt(provider);
    f.replies.push(
      Response.json({ url: pending.url }),
      Response.json({ connected: true })
    );
    const openBrowser = async (address: string) => {
      expect(address).toBe(pending.url);
      const { callback, code, state } = pending;
      const invalid = await Promise.all([
        send(callback, "other.test"),
        send(callback.replace("/callback", "/different")),
        send(callback.replace(state, "wrong")),
        send(`${callback}&state=${state}`),
        send(`${callback}&code=${code}`),
        send(callback.replace(code, `${code}%23${state}`)),
        send(callback.replace(code, `${code}%23other`)),
        send(`${callback}&error=denied`),
      ]);
      expect(
        invalid.every(
          (reply) => reply.status === 400 && !reply.body.includes(code)
        )
      ).toBe(true);
      const first = await send(`${callback}&scope=ignored`);
      expect(first.status).toBe(200);
      expect(first.body).not.toContain(code);
      const repeated = await send(callback);
      expect(repeated.status).toBe(400);
    };
    await run(f.browser(openBrowser), login);
    expect(f.requests.map((r) => new URL(r.url).pathname)).toEqual([
      "/pool/v1/sign-in/start",
      "/pool/v1/sign-in/complete",
    ]);
    expect(
      f.requests.every(
        (r) =>
          r.headers.get("authorization") === `Bearer ${f.sessions[0]}` &&
          !r.headers.has("cookie") &&
          !r.headers.has("origin") &&
          r.redirect === "error"
      )
    ).toBe(true);
    expect(await f.requests[0]?.json()).toEqual({ account: "slot-a" });
    expect(await f.requests[1]?.json()).toEqual({
      account: "slot-a",
      callback: pending.callback,
    });
    expect(f.output).toEqual([]);
    expect(f.notes).toEqual(["Account connected."]);
  }
);

it("refuses untrusted registrations and ambiguous parameters before listening", () => {
  const { url, state } = attempt();
  for (const value of [
    url.replace("claude.ai", "example.com"),
    url.replace(claude.client, "other"),
    url.replace("54545", "54546"),
    url.replace("S256", "plain"),
    url.replace("user%3Aprofile", "user%3Aadmin"),
    `${url}&request_uri=unexpected`,
    url.replace(state, "abc"),
    `${url}&state=${state}`,
    `${url}#fragment`,
  ]) {
    expect(() => authorization({ url: value })).toThrow("Unexpected");
  }
});

it("refuses stale credentials and invalid account names before browser launch", async () => {
  const f = fixture();
  await f.signed();
  await expect(run(f.rt, ["sign-in", "../other"])).rejects.toThrow(
    "configured account"
  );
  f.replies.push(Response.json({}, { status: 403 }));
  await expect(run(f.rt, login)).rejects.toThrow("denied");
  expect(f.requests).toHaveLength(1);
});

it("keeps the same administrator session when the member login changes", async () => {
  const f = fixture();
  const pending = attempt();
  await f.signed();
  f.replies.push(
    Response.json({ url: pending.url }),
    Response.json({ connected: true })
  );
  const openBrowser = async () => {
    await f.rt.vault.setPassword(
      JSON.stringify({
        origin: "https://example.com",
        session: randomBytes(32).toString("hex"),
        expiresAt: 999_999,
      })
    );
    await send(pending.callback);
  };
  await run(f.browser(openBrowser), login);
  expect(f.requests).toHaveLength(2);
  expect(f.sessions).toHaveLength(1);
});

it("fails closed on an occupied callback port", async () => {
  const f = fixture();
  await f.signed();
  f.replies.push(Response.json({ url: attempt().url }));
  const server = createServer();
  server.listen(54_545, "127.0.0.1");
  await once(server, "listening");
  try {
    await expect(run(f.rt, login)).rejects.toThrow("loopback");
  } finally {
    server.close();
  }
  expect(f.requests).toHaveLength(1);
});

it("refuses an expired return and never sends an exchange after the deadline", async () => {
  const f = fixture();
  const pending = attempt();
  await f.signed();
  f.replies.push(Response.json({ url: pending.url }));
  const openBrowser = async () => {
    await f.rt.pause(300_001);
    await send(pending.callback);
  };
  await expect(run(f.browser(openBrowser), login)).rejects.toThrow("expired");
  expect(f.requests).toHaveLength(1);
});
it("does not retry a denied exchange with a different account", async () => {
  const f = fixture();
  const pending = attempt();
  await f.signed();
  f.replies.push(
    Response.json({ url: pending.url }),
    Response.json({ error: pending.code }, { status: 403 })
  );
  const openBrowser = async () => {
    await send(pending.callback);
  };
  await expect(run(f.browser(openBrowser), login)).rejects.toThrow(
    "administrator session ended"
  );
  expect(await f.requests[1]?.json()).toEqual({
    account: "slot-a",
    callback: pending.callback,
  });
  expect(f.requests).toHaveLength(2);
  expect(f.notes).toEqual([]);
  expect(f.output).toEqual([]);
});

it("warns about a possible pending sign-in without retrying a withheld link", async () => {
  const f = fixture();
  await f.signed();
  f.replies.push(
    Response.json({ error: "outcome_unknown" }, { status: 502 }),
    Response.json({ error: "blocked" }, { status: 409 })
  );
  const result = run(f.rt, login);
  await expect(result).rejects.toThrow(
    /may have started.*No link was returned.*pools admin status.*five minutes/u
  );
  await expect(result).rejects.not.toThrow("slot-a");
  expect(f.requests).toHaveLength(1);
  expect(f.adminRequests.at(-1)?.url).toBe(
    "https://example.com/access/v1/logout"
  );
  await expect(run(f.rt, login)).rejects.toThrow("Sign-in blocked");
  expect(new Set(f.sessions).size).toBe(2);
  expect(f.requests.map((r) => new URL(r.url).pathname)).toEqual([
    "/pool/v1/sign-in/start",
    "/pool/v1/sign-in/start",
  ]);
  expect(f.notes).toEqual([]);
  expect(f.output).toEqual([]);
});

it("never resubmits an unconfirmed provider callback", async () => {
  const f = fixture();
  const pending = attempt();
  await f.signed();
  f.replies.push(
    Response.json({ url: pending.url }),
    Response.json(
      { error: "outcome_unknown", detail: pending.code },
      { status: 500 }
    ),
    Response.json({ connected: true })
  );
  const openBrowser = async () => {
    await send(pending.callback);
  };
  const result = run(f.browser(openBrowser), login);
  await expect(result).rejects.toThrow(
    "pools admin status <account> --url <same-origin>"
  );
  await expect(result).rejects.toThrow("audit log before retrying");
  await expect(result).rejects.not.toThrow(pending.code);
  expect(f.requests).toHaveLength(2);
  expect(f.notes).toEqual([]);
  expect(f.output).toEqual([]);
});

it.each([
  { phase: "start", status: 400, message: "HTTP 400", opens: 0, requests: 1 },
  {
    phase: "start",
    status: 404,
    message: "route unavailable",
    opens: 0,
    requests: 1,
  },
  {
    phase: "complete",
    status: 404,
    message: "route unavailable",
    opens: 1,
    requests: 2,
  },
  {
    phase: "start",
    status: 409,
    message: "Check the account slot",
    opens: 0,
    requests: 1,
  },
  {
    phase: "complete",
    status: 400,
    message: "HTTP 400",
    opens: 1,
    requests: 2,
  },
  {
    phase: "complete",
    status: 409,
    message: "Check the account slot",
    opens: 1,
    requests: 2,
  },
])(
  "stops on HTTP $status at $phase without replaying sign-in",
  async ({ phase, status, message, opens, requests }) => {
    const f = fixture();
    const pending = attempt();
    await f.signed();
    if (phase === "complete") {
      f.replies.push(Response.json({ url: pending.url }));
    }
    f.replies.push(Response.json({ detail: pending.code }, { status }));
    let opened = 0;
    const openBrowser = async () => {
      opened += 1;
      await send(pending.callback);
    };
    const result = run(f.browser(openBrowser), login);
    await expect(result).rejects.toThrow(message);
    await expect(result).rejects.not.toThrow("unconfirmed");
    await expect(result).rejects.not.toThrow(pending.code);
    expect(opened).toBe(opens);
    expect(f.requests).toHaveLength(requests);
    expect(f.notes).toEqual([]);
    expect(f.output).toEqual([]);
  }
);

it.each([
  { connected: false },
  {
    connected: false,
    confirmation: { written: true, check: "/pool/v1/sign-in/status" },
  },
])(
  "reports storage once and asks for another read when status is unavailable",
  async (reply) => {
    const f = fixture();
    const pending = attempt();
    await f.signed();
    f.replies.push(
      Response.json({ url: pending.url }),
      Response.json(reply),
      Response.json({ error: "managed_unavailable" }, { status: 503 })
    );
    await run(
      f.browser(async () => {
        await send(pending.callback);
      }),
      login
    );
    expect(f.notes).toEqual([
      "Sign-in stored. Connectivity is not confirmed yet. Run pools admin status <account> --url <same-origin>. Never resubmit the callback.",
    ]);
    await expect(run(f.rt, ["admin", "status", "slot-a"])).rejects.toThrow(
      "Could not check connectivity right now. Retry pools admin status <account> --url <same-origin> later. Do not repeat the sign-in."
    );
    expect(f.requests.map((req) => new URL(req.url).pathname)).toEqual([
      "/pool/v1/sign-in/start",
      "/pool/v1/sign-in/complete",
      "/pool/v1/sign-in/status",
    ]);
    expect(f.output).toEqual([]);
  }
);

it.each([
  { outcome: "unexpected fields", status: 200, connected: false },
  { outcome: "contradictory", status: 200, connected: false },
  { outcome: "untrusted status path", status: 200, connected: false },
  { outcome: "malformed", status: 200, connected: "invalid" },
  { outcome: "accepted", status: 202, connected: true },
  { outcome: "lost", status: undefined, connected: undefined },
])(
  "requires an audit check after a submitted callback with $outcome confirmation",
  async ({ status, connected, outcome }) => {
    const f = fixture();
    const pending = attempt();
    await f.signed();
    f.replies.push(Response.json({ url: pending.url }));
    if (status !== undefined) {
      const confirmation = {
        written: outcome !== "contradictory",
        check:
          outcome === "untrusted status path"
            ? pending.code
            : "/pool/v1/sign-in/status",
      };
      const body =
        outcome === "contradictory" || outcome === "untrusted status path"
          ? { connected, confirmation }
          : { connected, detail: pending.code };
      f.replies.push(Response.json(body, { status }));
    }
    const openBrowser = async () => {
      await send(pending.callback);
    };
    const result = run(f.browser(openBrowser), login);
    await expect(result).rejects.toThrow(
      "account slot with the private audit log"
    );
    await expect(result).rejects.toThrow("private audit log before retrying");
    await expect(result).rejects.not.toThrow(pending.code);
    await expect(result).rejects.not.toThrow(f.session);
    expect(f.requests).toHaveLength(2);
    expect(f.notes).toEqual([]);
    expect(f.output).toEqual([]);
  }
);
