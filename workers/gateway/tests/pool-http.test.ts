import assert from "node:assert/strict";
import { createServer } from "node:http";

import type { Schema } from "effect";
import { onTestFinished, test } from "vitest";

import { poolEndpoints } from "../src/pool-handlers.ts";
import { ok } from "../src/pool-http.ts";
import { listenOn } from "./door-fixture.ts";

const origin = "https://console.example.org";
const session = "private-session-canary";
const deviceCode = "private-device-canary";
const account = "slot-a";
const state = "a".repeat(64);
const redirect = "http://localhost:1455/auth/callback";
const callback = `${redirect}?code=temporary-canary&state=${state}`;
const authorize = `https://auth.openai.com/oauth/authorize?state=${state}&redirect_uri=${encodeURIComponent(redirect)}`;
const browser = { origin };
const cli = { authorization: `Bearer ${session}` };

const setup = async () => {
  let polls = 0;
  const issuer = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/access/v1/device/start") {
      res.end(
        JSON.stringify({
          deviceCode,
          userCode: "ABCD",
          interval: 5,
          verificationUri: "https://issuer.example.org/login",
          expiresIn: 300,
          unexpected: session,
        })
      );
    } else if (req.url === "/access/v1/device/poll") {
      polls += 1;
      if (polls === 1) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: "slow_down" }));
        return;
      }
      res.end(JSON.stringify({ session, expiresAt: Date.now() + 120_000 }));
    } else {
      res.end(JSON.stringify({ revoked: true }));
    }
  });
  const accessPort = await listenOn(issuer);
  onTestFinished(() => {
    issuer.close();
  });
  const actor = { admin: true, expiresAt: Date.now() + 300_000 };
  const control = { calls: 0, reads: 0, url: authorize };
  let binding: string | undefined;
  let connected = false;
  const handler = poolEndpoints(
    {
      origin,
      accessPort,
      verifySession: async (token) => {
        if (token !== session && token !== "other") {
          throw new Error(token);
        }
        return await Promise.resolve(actor);
      },
      proxy: {
        inventory: async () =>
          await Promise.resolve(
            [account, "slot-b"].map((slot) => ({
              account: slot,
              provider: "codex",
              connected,
            }))
          ),
        signIn: async (slot, token) => {
          control.calls += 1;
          binding = slot + token;
          return await Promise.resolve({ url: control.url });
        },
        complete: async (slot, token, address) => {
          control.calls += 1;
          if (binding !== slot + token || address !== callback) {
            throw new Error(address);
          }
          binding = undefined;
          connected = true;
          await Promise.resolve();
        },
      },
    },
    async () => {
      control.reads += 1;
      return await Promise.resolve(ok({ view: "restricted" }));
    }
  );
  const gateway = createServer((req, res) => {
    void handler(req, res);
  });
  const port = await listenOn(gateway);
  onTestFinished(() => {
    gateway.close();
  });
  const post = async (
    path: string,
    headers: Record<string, string>,
    body: Schema.JsonObject = {}
  ) => {
    const response = await fetch(`http://127.0.0.1:${port}/pool/v1/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    const setCookie = response.headers.get("set-cookie") ?? "";
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(text + setCookie, /canary/u);
    return {
      status: response.status,
      text,
      setCookie,
      cookie: setCookie.split(";")[0] ?? "",
    };
  };
  return { actor, control, post };
};

const login = async (post: Awaited<ReturnType<typeof setup>>["post"]) => {
  const start = await post("start", browser);
  assert.match(start.text, /ABCD/u);
  assert.match(
    start.setCookie,
    /^__Host-models=\w+; Secure; HttpOnly; SameSite=Strict; Path=\/; Max-Age=300$/u
  );
  const pending = { ...browser, cookie: start.cookie };
  const wait = await post("poll", pending);
  assert.equal(wait.text, '{"pending":"slow_down"}');
  const signedIn = await post("poll", pending);
  assert.equal(signedIn.status, 200);
  assert.notEqual(signedIn.cookie, start.cookie);
  const replay = await post("poll", pending);
  assert.equal(replay.status, 401);
  return { ...browser, cookie: signedIn.cookie };
};

test("only a fresh admin session opens private reads, including after role changes and revocation", async () => {
  const { actor, control, post } = await setup();
  const headers = await login(post);
  await Promise.all(
    [
      {},
      cli,
      { ...headers, origin: "https://other.example.org" },
      { ...headers, ...cli },
      { ...headers, cookie: `${headers.cookie}; ${headers.cookie}` },
    ].map(async (invalid) => {
      const denied = await post("overview", invalid);
      assert.equal(denied.status, 403);
    })
  );
  const absent = await post("overview", browser, { admin: true });
  assert.equal(absent.status, 401);
  const report = await post("overview", headers);
  assert.equal(report.status, 200);
  actor.admin = false;
  const denied = await post("overview", headers, { admin: true });
  assert.equal(denied.status, 403);
  actor.admin = true;
  actor.expiresAt = Date.now() - 1;
  const expired = await post("overview", headers);
  assert.equal(expired.status, 401);
  assert.equal(control.reads, 1);
});

test("logout removes the browser session, even if a caller reuses its cookie", async () => {
  const { post } = await setup();
  const headers = await login(post);
  const logout = await post("logout", headers);
  assert.match(logout.setCookie, /Max-Age=0/u);
  const replay = await post("overview", headers);
  assert.equal(replay.status, 401);
});

test("the provider callback reaches only the configured slot through the CLI session", async () => {
  const { actor, control, post } = await setup();
  const start = "sign-in/start";
  const complete = "sign-in/complete";
  await Promise.all(
    [
      { ...cli, origin },
      { ...cli, cookie: "a=b" },
      { authorization: "Bearer inference" },
    ].map(async (headers) => {
      const denied = await post(start, headers, { account });
      assert.equal(denied.status, 403);
    })
  );
  control.url = "https://elsewhere.example.org";
  const refused = await post(start, cli, { account });
  assert.equal(refused.status, 503);
  control.url = authorize;
  const opened = await post(start, cli, { account });
  assert.equal(opened.text, JSON.stringify({ url: authorize }));
  await Promise.all(
    [
      `${callback}#hash`,
      `${callback}&state=x`,
      `${callback}&other=x`,
      callback.replace("localhost", "example.org"),
      callback.replace("/auth", "/other"),
      callback.replace(state, "bad"),
    ].map(async (invalid) => {
      const denied = await post(complete, cli, { account, callback: invalid });
      assert.equal(denied.status, 400);
    })
  );
  assert.equal(control.calls, 2);
  actor.admin = false;
  const denied = await post(complete, cli, { account, callback });
  assert.equal(denied.status, 403);
  actor.admin = true;
  const wrongAccount = await post(complete, cli, {
    account: "slot-b",
    callback,
  });
  assert.equal(wrongAccount.status, 503);
  const wrongSession = await post(
    complete,
    { authorization: "Bearer other" },
    { account, callback }
  );
  assert.equal(wrongSession.status, 503);
  const success = await post(complete, cli, { account, callback });
  assert.equal(success.text, '{"connected":true}');
  const replay = await post(complete, cli, { account, callback });
  assert.equal(replay.status, 503);
});
