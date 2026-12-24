import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

import { Schema } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";

import { adminSignIn } from "../src/admin-sign-in.ts";
import { issue, login, logout, manage, secret, verify } from "../src/keys.ts";
import type { Transaction } from "../src/keys.ts";
import { issuer } from "../src/testing.ts";
import { PolicySchema } from "../src/trust.ts";
import type { Policy } from "../src/trust.ts";

const redirect = "http://127.0.0.1:53682/callback";
const pkce = () => {
  const verifier = secret();
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
};

const base = {
  teams: [{ group: "staff", team: "alpha" }],
  admins: ["staff"],
  toolsOnly: [],
  entitlements: [],
  maxConcurrent: 1,
  staticPerMinute: 1,
};

const trusted = async () => {
  const idp = await issuer();
  const roots = getCACertificates();
  setDefaultCACertificates([readFileSync(idp.caFile)]);
  onTestFinished(() => {
    setDefaultCACertificates(roots);
    idp.close();
    vi.useRealTimers();
  });
  const policy: Policy = { ...base, ...idp.oidc };
  return { idp, policy };
};

it("redeems an approval only with the verifier of the machine that started it", async () => {
  const { idp, policy } = await trusted();
  const flow = adminSignIn(policy);
  const own = pkce();
  const started = flow.start(
    { redirectUri: redirect, codeChallenge: own.challenge },
    3
  );
  const url = new URL(started.url);
  expect(url.origin + url.pathname).toBe(policy.authorizationEndpoint);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    response_type: "code",
    client_id: policy.clientId,
    redirect_uri: redirect,
    code_challenge: own.challenge,
    code_challenge_method: "S256",
    acr_values: policy.acr,
    max_age: "300",
    scope: "openid",
  });
  const approval = idp.authorize(started.url, "subject");
  // Whoever holds only the approval cannot redeem it, and the issuer is not asked.
  const before = idp.requests();
  await expect(
    flow.complete({ ...approval, codeVerifier: pkce().verifier })
  ).rejects.toMatchObject({ status: 400, code: "access_denied" });
  expect(idp.requests()).toBe(before);
  // The state was spent by that attempt.
  await expect(
    flow.complete({ ...approval, codeVerifier: own.verifier })
  ).rejects.toMatchObject({ status: 400, code: "expired_token" });

  const again = flow.start(
    { redirectUri: redirect, codeChallenge: own.challenge },
    3
  );
  const granted = idp.authorize(again.url, "subject");
  await expect(
    flow.complete({ ...granted, codeVerifier: own.verifier })
  ).resolves.toEqual({ subject: "subject", revision: 3 });
  await expect(
    flow.complete({ ...granted, codeVerifier: own.verifier })
  ).rejects.toMatchObject({ code: "expired_token" });
});

it("reports an issuer outage as unavailable and a refused or injected code as denied", async () => {
  const { idp, policy } = await trusted();
  const flow = adminSignIn(policy);
  const own = pkce();
  const begin = () =>
    flow.start({ redirectUri: redirect, codeChallenge: own.challenge }, 1);
  // A code the issuer never issued.
  const unknown = idp.authorize(begin().url, "subject");
  await expect(
    flow.complete({ ...unknown, code: secret(), codeVerifier: own.verifier })
  ).rejects.toMatchObject({ status: 400, code: "access_denied" });
  // A code approved for one sign-in, redeemed against another sign-in's state
  // and verifier: the issuer's PKCE check refuses it.
  const other = pkce();
  const victim = idp.authorize(begin().url, "subject");
  const attacker = flow.start(
    { redirectUri: redirect, codeChallenge: other.challenge },
    1
  );
  const attackerState = new URL(attacker.url).searchParams.get("state") ?? "";
  await expect(
    flow.complete({
      state: attackerState,
      code: victim.code,
      codeVerifier: other.verifier,
    })
  ).rejects.toMatchObject({ status: 400, code: "access_denied" });
  // The key set is unreachable after the code was redeemed.
  const approved = idp.authorize(begin().url, "subject");
  idp.setUnavailable(true);
  await expect(
    flow.complete({ ...approved, codeVerifier: own.verifier })
  ).rejects.toMatchObject({ status: 503 });
});

it("refuses new sign-ins once the pending table is full", async () => {
  const { policy } = await trusted();
  const flow = adminSignIn(policy);
  const { challenge } = pkce();
  for (const _entry of Array.from({ length: 16_384 })) {
    flow.start({ redirectUri: redirect, codeChallenge: challenge }, 1);
  }
  expect(() =>
    flow.start({ redirectUri: redirect, codeChallenge: challenge }, 1)
  ).toThrow(expect.objectContaining({ status: 429 }));
});

it("accepts only a loopback redirect and a well-formed challenge", async () => {
  const { policy } = await trusted();
  const flow = adminSignIn(policy);
  const { challenge } = pkce();
  for (const redirectUri of [
    "https://127.0.0.1:53682/callback",
    "http://localhost:53682/callback",
    "http://[::1]:53682/callback",
    "http://127.0.0.1:80/callback",
    "http://127.0.0.1:01024/callback",
    "http://127.0.0.1:65536/callback",
    "http://127.0.0.1:53682/other",
    "http://127.0.0.1:53682/callback?x=1",
    "http://127.0.0.2:53682/callback",
    "https://example.org/callback",
  ]) {
    expect(() =>
      flow.start({ redirectUri, codeChallenge: challenge }, 1)
    ).toThrow(expect.objectContaining({ code: "invalid_request" }));
  }
  for (const codeChallenge of ["", "short", `${challenge}=`, "a".repeat(44)]) {
    expect(() =>
      flow.start({ redirectUri: redirect, codeChallenge }, 1)
    ).toThrow(expect.objectContaining({ code: "invalid_request" }));
  }
});

it("refuses a stale authentication, a wrong nonce and an expired sign-in", async () => {
  const { idp, policy } = await trusted();
  const flow = adminSignIn(policy);
  const own = pkce();
  const begin = () =>
    flow.start({ redirectUri: redirect, codeChallenge: own.challenge }, 1);
  const now = Math.floor(Date.now() / 1000);
  await Promise.all(
    [{ auth_time: now - 400 }, { nonce: "other" }, { acr: "other" }].map(
      async (claims) => {
        const approval = idp.authorize(begin().url, "subject", claims);
        await expect(
          flow.complete({ ...approval, codeVerifier: own.verifier })
        ).rejects.toMatchObject({ code: "access_denied" });
      }
    )
  );
  vi.useFakeTimers({ toFake: ["Date"] });
  const late = idp.authorize(begin().url, "subject");
  vi.setSystemTime(Date.now() + 600_001);
  await expect(
    flow.complete({ ...late, codeVerifier: own.verifier })
  ).rejects.toMatchObject({ code: "expired_token" });
});

const directory = (): Transaction => ({
  state: {
    users: [
      { userName: "One", externalId: "admin", id: "one", active: true },
      { userName: "Two", externalId: "member", id: "two", active: true },
    ],
    groups: [
      { displayName: "Staff", externalId: "staff", id: "a", members: ["one"] },
      { displayName: "Team", externalId: "team", id: "b", members: ["two"] },
    ],
    credentials: [],
    counters: [],
    revision: 1,
  },
  audit: [],
  now: 60_000,
  policy: {
    ...base,
    teams: [
      { group: "staff", team: "alpha" },
      { group: "team", team: "alpha" },
    ],
    issuer: "https://example.org",
    clientId: "test",
    acr: "mfa",
    deviceEndpoint: "https://example.org/device",
    tokenEndpoint: "https://example.org/token",
    jwksUri: "https://example.org/keys",
    verificationOrigin: "https://example.org",
  },
});

it("refuses an authorization endpoint that carries its own query", async () => {
  const { policy } = await trusted();
  expect(() =>
    adminSignIn({
      ...policy,
      authorizationEndpoint: `${policy.authorizationEndpoint}?prompt=none`,
    })
  ).toThrow(expect.objectContaining({ status: 503 }));
});

it("sends every sign-in to the fixed callback port, whatever the client offers", async () => {
  const { idp, policy } = await trusted();
  const flow = adminSignIn({ ...policy, adminCallbackPort: 28_741 });
  const own = pkce();
  const started = flow.start(
    { redirectUri: redirect, codeChallenge: own.challenge },
    1
  );
  expect(Object.keys(started)).toEqual(["url", "expiresIn"]);
  expect(new URL(started.url).searchParams.getAll("redirect_uri")).toEqual([
    "http://127.0.0.1:28741/callback",
  ]);
  const approval = idp.authorize(started.url, "member");
  // The issuer redeems a code only with the address it was issued for.
  await expect(
    flow.complete({ ...approval, codeVerifier: own.verifier })
  ).resolves.toMatchObject({ subject: "member" });
  expect(() =>
    flow.start(
      {
        redirectUri: "http://localhost:28741/callback",
        codeChallenge: own.challenge,
      },
      1
    )
  ).toThrow(expect.objectContaining({ status: 400 }));
});

it("refuses a callback port that cannot work and one without a sign-in to use it", () => {
  const { policy: none } = directory();
  const policy = {
    ...none,
    authorizationEndpoint: "https://example.org/authorize",
  };
  const accepts = Schema.is(PolicySchema);
  expect(accepts(policy)).toBe(true);
  for (const port of [1024, 28_741, 65_535]) {
    expect(accepts({ ...policy, adminCallbackPort: port })).toBe(true);
  }
  for (const port of [
    0,
    80,
    1023,
    1455,
    6000,
    54_545,
    65_536,
    28_741.5,
    "28741",
    null,
  ]) {
    expect(accepts({ ...policy, adminCallbackPort: port })).toBe(false);
  }
  expect(accepts(none)).toBe(true);
  expect(accepts({ ...none, adminCallbackPort: 28_741 })).toBe(false);
});

it("refuses every administrator sign-in when none is configured", () => {
  const flow = adminSignIn(directory().policy);
  expect(() =>
    flow.start({ redirectUri: redirect, codeChallenge: pkce().challenge }, 1)
  ).toThrow(expect.objectContaining({ status: 404 }));
});

it("grants administrator rights only to an administrator session, which issues no keys", () => {
  const tx = directory();
  expect(() => login(tx, "member", 1, "admin")).toThrow(
    expect.objectContaining({ status: 400, code: "access_denied" })
  );
  const device = login(tx, "admin", 1);
  const admin = login(tx, "admin", 1, "admin");
  expect(admin.expiresAt).toBe(tx.now + 900_000);
  expect(verify(tx, device.session, "session").admin).toBe(false);
  expect(verify(tx, admin.session, "session").admin).toBe(true);
  expect(() => manage(tx, device.session)).toThrow(
    expect.objectContaining({ status: 403 })
  );
  expect(manage(tx, admin.session)).toEqual({ keys: [], next: null });
  for (const kind of ["short", "static", "tools"] as const) {
    expect(() => issue(tx, admin.session, kind, false)).toThrow(
      expect.objectContaining({ status: 401 })
    );
  }
  expect(logout(tx, admin.session)).toEqual({ revoked: true });
  expect(() => verify(tx, admin.session, "session")).toThrow(
    expect.objectContaining({ status: 401 })
  );
  expect(tx.audit.map(({ action }) => action)).toEqual([
    "issue.session",
    "issue.admin",
    "list",
    "logout",
  ]);
});
