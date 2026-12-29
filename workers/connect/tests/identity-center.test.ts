// An AWS IAM Identity Center sign-in against a stand-in AWS: the device sign-in, the portal's
// token header, renewal with the stored client, requests signed as a role with the role's keys
// kept in connect, and signing out at AWS when the account is removed.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { onTestFinished, test } from "vitest";

import {
  accountsOf,
  deleteAccount,
  findAccount,
  services,
  storedAccount,
} from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { DeviceSignIns } from "../src/device-sign-in.ts";
import type { DeviceState } from "../src/device-sign-in.ts";
import { wasNotSent } from "../src/failures.ts";
import { removeAccountLive, requestLive } from "../src/functions.ts";
import { DISCARDED, Grant } from "../src/grant.ts";
import { listLimitsLive } from "../src/limits.ts";
import { whyNot as whyNotSaid } from "../src/services.ts";
import { tokenName, TokenStore } from "../src/token-store.ts";
import { attemptWords } from "../ui/src/failure-words.ts";
import { narrowedAtTokenWrite, removedAtTokenWrite } from "./account-races.ts";
import { expectEnded, posted, expectWaiting } from "./attempt-checks.ts";
import { CLIENT_SECRET, KEYS, startAwsStandIn } from "./aws-stand-in.ts";
import type { AwsStandIn } from "./aws-stand-in.ts";
import { makeWorld, open } from "./harness.ts";
import type { Intercept, World } from "./harness.ts";
import { firstSaveHeld } from "./held-save.ts";

/** Why connect refuses a description, as the words it says. */
const whyNot = (service: Parameters<typeof whyNotSaid>[0]) =>
  whyNotSaid(service)?.text;

const PORTAL_HOST = "example.awsapps.com";
const REGION = "eu-west-1";

/** The description the aws worker registers, at the stand-in. */
const describe = (stand: AwsStandIn): Service => ({
  api: {
    base_url: stand.portal,
    pass_headers: ["mcp-session-id"],
    send_headers: ["mcp-session-id", "mcp-protocol-version"],
    signed: [
      {
        base_url: stand.url,
        name: "mcp",
        region: "us-east-1",
        service: "aws-mcp",
      },
    ],
  },
  auth: { scopes: ["sso:account:access"], type: "aws_identity_center" },
  id: "aws",
  name: "AWS",
  site: {
    example: PORTAL_HOST,
    kind: "host",
    name: "AWS access portal",
    region: "Identity Center region",
  },
});

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

/** A stand-in AWS and a world whose Identity Center OIDC API is it. */
const setUp = async (intercept?: Intercept) => {
  const stand = await startAwsStandIn();
  const world = makeWorld({ oidc: () => stand.url }, intercept);
  const opened = open(world);
  onTestFinished(async () => {
    await opened.close();
    await stand.close();
  });
  return { aws: describe(stand), stand, world, ...opened };
};

/** Wait until the device sign-in is no longer waiting for the person, and say where it ended. */
const settled = (id: string) =>
  Effect.gen(function* settle() {
    const signIns = yield* DeviceSignIns;
    let state: DeviceState | undefined = yield* signIns.state(id);
    while (state?._tag === "Waiting") {
      yield* Effect.yieldNow;
      state = yield* signIns.state(id);
    }
    return state;
  });

/** Sign `account` in through the device flow, the person approving at AWS. */
const signIn = (aws: Service, account = "work") =>
  Effect.gen(function* signingIn() {
    yield* services.set(aws.id, aws);
    const signIns = yield* DeviceSignIns;
    const id = yield* signIns.begin(aws, account, PORTAL_HOST, REGION);
    const first = yield* signIns.state(id);
    return { first, last: yield* settled(id) };
  });

test("the aws worker's description is taken, and its header lists may not carry a credential", async () => {
  const stand = await startAwsStandIn();
  onTestFinished(stand.close);
  const aws = describe(stand);
  assert.equal(whyNot(aws), undefined);
  const refused = (change: Partial<Service["api"]>) =>
    whyNot({ ...aws, api: { ...aws.api, ...change } });
  assert.match(
    refused({ send_headers: ["authorization"] }) ?? "",
    /send_headers/u
  );
  assert.match(
    refused({ send_headers: ["x-amz-security-token"] }) ?? "",
    /send_headers/u
  );
  assert.match(
    refused({ pass_headers: ["set-cookie"] }) ?? "",
    /pass_headers/u
  );
  assert.match(
    refused({
      signed: [
        {
          base_url: "http://example.com",
          name: "mcp",
          region: "us-east-1",
          service: "aws-mcp",
        },
      ],
    }) ?? "",
    /origins only/u
  );
  assert.match(
    refused({
      signed: [
        {
          base_url: stand.url,
          name: "mcp",
          region: "moon-1",
          service: "aws-mcp",
        },
      ],
    }) ?? "",
    /not an AWS region/u
  );
  assert.match(
    whyNot({ ...aws, identity: { id: "id", path: "/me" } }) ?? "",
    /takes no identity/u
  );
  // Signing as a role is only for an Identity Center sign-in.
  const { site: _portal, ...rest } = aws;
  assert.match(
    whyNot({
      ...rest,
      api: { ...aws.api, base_url: stand.url },
      auth: { in: "header", name: "X-Key", type: "api_key" },
    }) ?? "",
    /api\.signed is for an Identity Center sign-in/u
  );
});

test("a device sign-in shows AWS's code, waits for the person, and saves the account by its portal", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* deviceSignIn() {
      const { first, last } = yield* signIn(aws);
      const record = yield* storedAccount({ account: "work", service: "aws" });
      const stored = yield* (yield* TokenStore).read(tokenName("aws", "work"));
      return { first, last, record, stored };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, last, record, stored } = exit.value;
  assert.equal(first?._tag, "Waiting");
  assert.ok(first?._tag === "Waiting");
  assert.equal(first.code, "WXYZ-1234");
  assert.equal(
    first.link,
    "https://device.sso.us-east-1.amazonaws.com/?user_code=WXYZ-1234"
  );
  assert.equal(last?._tag, "Done", JSON.stringify(last));
  // Pending once, then approved: it kept asking.
  assert.equal(stand.polls, 2);
  assert.deepEqual(stand.startUrls, [`https://${PORTAL_HOST}/start`]);
  assert.ok(Option.isSome(record));
  assert.equal(record.value.status, "connected");
  assert.equal(record.value.region, REGION);
  assert.equal(record.value.site, PORTAL_HOST);
  assert.deepEqual(record.value.identity, {
    id: `https://${PORTAL_HOST}/start`,
    name: PORTAL_HOST,
  });
  // The client's secret is kept with the tokens, in the token store, never on the record.
  assert.ok(!JSON.stringify(record.value).includes(CLIENT_SECRET));
  assert.ok(Option.isSome(stored));
  assert.ok(Redacted.value(stored.value).includes(CLIENT_SECRET));
});

test("of two sign-ins to one portal under two names, saved at once, one makes the account and the other says it is there", async () => {
  const held = firstSaveHeld("aws");
  const { aws, run, world } = await setUp(held.intercept);
  held.watch(world);
  const exit = await run(
    Effect.gen(function* bothAtOnce() {
      const ends = yield* Effect.all(
        [signIn(aws, "work"), signIn(aws, "home")],
        { concurrency: "unbounded" }
      );
      return {
        ends: new Set(ends.map(({ last }) => last?._tag)),
        kept: (yield* accountsOf("aws")).length,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { ends: new Set(["Done", "Failed"]), kept: 1 });
});

test("a link AWS hands back with a path and a query of its own is shown without them", async () => {
  const { aws, run, stand } = await setUp();
  stand.link =
    "https://device.sso.us-east-1.amazonaws.com/evil?redirect=https://elsewhere.example.com/&user_code=AAAA-BBBB";
  stand.userCode = "AAAA-BBBB";
  const exit = await run(
    Effect.gen(function* ownPath() {
      const { first } = yield* signIn(aws);
      return first;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const first = exit.value;
  assert.ok(first?._tag === "Waiting", JSON.stringify(first));
  assert.equal(first.code, "AAAA-BBBB");
  assert.equal(
    first.link,
    "https://device.sso.us-east-1.amazonaws.com/?user_code=AAAA-BBBB"
  );
});

test("a sign-in whose user code is not one connect shows does not start", async () => {
  const { aws, run, stand } = await setUp();
  stand.userCode = "AAAA-BBBB&redirect=https://elsewhere.example.com";
  const exit = await run(
    Effect.gen(function* oddCode() {
      yield* services.set(aws.id, aws);
      const signIns = yield* DeviceSignIns;
      return yield* signIns
        .begin(aws, "work", PORTAL_HOST, REGION)
        .pipe(Effect.exit);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const refused = failure(exit.value);
  assert.equal(refused._tag, "SignInFailed");
  assert.equal(refused.kind, "service");
  assert.equal(
    refused.reason.includes("elsewhere.example.com"),
    false,
    refused.reason
  );
  assert.equal(stand.polls, 0);
});

test("a sign-in whose link AWS hands back is not AWS's does not start, and the link is never shown", async () => {
  const { aws, run, stand } = await setUp();
  stand.link = "https://device.example.com/?user_code=WXYZ-1234";
  stand.page = "https://device.example.com/";
  const exit = await run(
    Effect.gen(function* foreignLink() {
      yield* services.set(aws.id, aws);
      const signIns = yield* DeviceSignIns;
      return yield* signIns
        .begin(aws, "work", PORTAL_HOST, REGION)
        .pipe(Effect.exit);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const refused = failure(exit.value);
  assert.equal(refused._tag, "SignInFailed");
  assert.equal(refused.kind, "service");
  assert.equal(refused.reason.includes("device.example.com"), false);
  // Nothing was waited on: AWS was never asked for the token.
  assert.equal(stand.polls, 0);
});

test("a sign-in declined at AWS saves nothing and says so", async () => {
  const { aws, run, stand } = await setUp();
  stand.answer = "decline";
  const exit = await run(
    Effect.gen(function* declined() {
      const { last } = yield* signIn(aws);
      return {
        last,
        record: yield* storedAccount({ account: "work", service: "aws" }),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.last?._tag, "Failed");
  assert.ok(exit.value.last?._tag === "Failed");
  assert.match(exit.value.last.reason, /declined at AWS/u);
  assert.ok(Option.isNone(exit.value.record));
});

test("portal requests carry the token in AWS's header, and a refused token is renewed with the stored client", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* portal() {
      yield* signIn(aws);
      const first = yield* requestLive.handler({
        method: "GET",
        path: "/assignment/accounts",
        service: "aws",
      });
      // AWS stops taking the token: connect renews it and asks again.
      for (const token of stand.tokens) {
        stand.deadTokens.add(token);
      }
      const second = yield* requestLive.handler({
        method: "GET",
        path: "/assignment/accounts",
        service: "aws",
      });
      return { first, second };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.first.status, 200);
  assert.equal(exit.value.second.status, 200);
  assert.equal(stand.tokens.length, 2);
});

test("AWS asking a renewal to slow down does not ask the person to sign in again", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* slowed() {
      yield* signIn(aws);
      for (const token of stand.tokens) {
        stand.deadTokens.add(token);
      }
      stand.refusal = { at: "/token", code: "slow_down", status: 400 };
      const answer = yield* requestLive
        .handler({
          method: "GET",
          path: "/assignment/accounts",
          service: "aws",
        })
        .pipe(Effect.exit);
      return {
        answer,
        record: yield* storedAccount({ account: "work", service: "aws" }),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(failure(exit.value.answer)._tag, "ServiceUnavailable");
  assert.ok(Option.isSome(exit.value.record));
  assert.equal(exit.value.record.value.status, "connected");
});

// A limit and a timeout are said with a 400 and a 408 that name their exception in __type alone.
// https://docs.aws.amazon.com/singlesignon/latest/OIDCAPIReference/CommonErrors.html
test.each([
  [{ status: 403 }, "ServiceUnavailable", "connected"],
  [{ status: 400 }, "ServiceUnavailable", "connected"],
  [{ status: 404 }, "ServiceUnavailable", "connected"],
  [{ status: 408 }, "ServiceUnavailable", "connected"],
  [
    { status: 400, type: "ThrottlingException" },
    "ServiceUnavailable",
    "connected",
  ],
  [
    { status: 408, type: "RequestTimeoutException" },
    "ServiceUnavailable",
    "connected",
  ],
  [
    { code: "invalid_request", reason: null, status: 400 },
    "SignInRequired",
    "needs_sign_in",
  ],
  // The organization's own encryption key is off: the session may be fine once it is on again.
  [
    { code: "invalid_request", reason: "KMS_DisabledException", status: 400 },
    "ServiceUnavailable",
    "connected",
  ],
  [
    { code: "access_denied", reason: "KMS_AccessDeniedException", status: 400 },
    "ServiceUnavailable",
    "connected",
  ],
  [{ code: "invalid_request", status: 403 }, "ServiceUnavailable", "connected"],
  [{ code: "invalid_request", status: 404 }, "ServiceUnavailable", "connected"],
  [{ code: "invalid_request", status: 408 }, "ServiceUnavailable", "connected"],
  [{ code: "invalid_request", status: 429 }, "ServiceUnavailable", "connected"],
  [{ code: "invalid_request", status: 500 }, "ServiceUnavailable", "connected"],
  [{ status: 401 }, "SignInRequired", "needs_sign_in"],
  [
    { code: "invalid_grant", status: 400, type: "InvalidGrantException" },
    "SignInRequired",
    "needs_sign_in",
  ],
  [
    { status: 400, type: "com.amazonaws.ssooidc#ExpiredTokenException" },
    "SignInRequired",
    "needs_sign_in",
  ],
  [
    { code: "InvalidGrantException", status: 403 },
    "SignInRequired",
    "needs_sign_in",
  ],
] as const)(
  "AWS refusing a renewal with %j ends in %s: only one that says the session is over ends the sign-in",
  async (refusal, tag, status) => {
    const { aws, run, stand } = await setUp();
    const exit = await run(
      Effect.gen(function* refused() {
        yield* signIn(aws);
        for (const token of stand.tokens) {
          stand.deadTokens.add(token);
        }
        stand.refusal = { at: "/token", ...refusal };
        const answer = yield* requestLive
          .handler({
            method: "GET",
            path: "/assignment/accounts",
            service: "aws",
          })
          .pipe(Effect.exit);
        const record = yield* storedAccount({
          account: "work",
          service: "aws",
        });
        return { answer, record };
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(failure(exit.value.answer)._tag, tag);
    assert.ok(Option.isSome(exit.value.record));
    assert.equal(exit.value.record.value.status, status);
  }
);

test("a signed request goes as the role, signed, with only declared headers, and the role's keys never come back", async () => {
  const { aws, run, stand } = await setUp();
  const sign = {
    account_id: "123456789012",
    origin: "mcp",
    role: "ReadOnly",
    wait_seconds: 30,
  };
  const exit = await run(
    Effect.gen(function* signed() {
      yield* signIn(aws);
      const first = yield* requestLive.handler({
        body: { jsonrpc: "2.0", method: "tools/list" },
        headers: {
          "Mcp-Protocol-Version": "2025-06-18",
          "mcp-session-id": "s0",
        },
        method: "POST",
        path: "/mcp",
        service: "aws",
        sign,
      });
      const second = yield* requestLive.handler({
        body: { jsonrpc: "2.0", method: "tools/list" },
        method: "POST",
        path: "/mcp",
        service: "aws",
        sign,
      });
      return { first, second };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first } = exit.value;
  assert.equal(stand.last.verified, true, "the stand-in checks the signature");
  assert.match(
    stand.last.headers.authorization ?? "",
    /\/us-east-1\/aws-mcp\/aws4_request,/u
  );
  assert.equal(stand.last.headers["x-amz-security-token"], KEYS.sessionToken);
  assert.equal(stand.last.headers["mcp-session-id"], undefined);
  assert.equal(first.status, 200);
  assert.equal(first.content_type, "text/event-stream");
  assert.ok(Schema.is(Schema.String)(first.body));
  const answer = JSON.stringify(first);
  for (const value of Object.values(KEYS)) {
    assert.ok(!answer.includes(value), "a role's key came back");
  }
  assert.equal(first.headers?.["mcp-session-id"], "session-1");
  assert.equal(first.headers?.["x-amz-request-id"], undefined);
  // The keys are kept in memory and used again.
  assert.deepEqual(stand.roleAsks, ["ReadOnly"]);
});

test("the headers a signed request sent are the declared ones, lowercased", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* signed() {
      yield* signIn(aws);
      return yield* requestLive.handler({
        headers: { "Mcp-Session-Id": "s1" },
        method: "POST",
        path: "/mcp",
        service: "aws",
        sign: {
          account_id: "123456789012",
          origin: "mcp",
          role: "ReadOnly",
          wait_seconds: 5,
        },
      });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(stand.last.headers["mcp-session-id"], "s1");
  assert.equal(stand.last.verified, true);
});

test.each(["portal", "origin"])(
  "a signed request reports the %s retry time without changing its failure",
  async (where) => {
    const { aws, run, stand } = await setUp();
    const portal = where === "portal";
    const exit = await run(
      Effect.gen(function* rateLimited() {
        yield* signIn(aws);
        const reply = yield* requestLive
          .handler({
            method: "GET",
            path: "/throttled",
            service: "aws",
            sign: {
              account_id: "123456789012",
              origin: "mcp",
              role: portal ? "Throttled" : "ReadOnly",
              wait_seconds: 5,
            },
          })
          .pipe(Effect.exit);
        if (portal) {
          assert.equal(failure(reply)._tag, "ServiceUnavailable");
        } else {
          assert.ok(Exit.isSuccess(reply));
          assert.equal(reply.value.status, 429);
        }
        return yield* listLimitsLive.handler({});
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    const [entry] = exit.value.accounts;
    assert.ok(entry?.refused_at !== undefined);
    assert.equal(entry.account, "work");
    assert.equal(entry.service, "aws");
    assert.equal(entry.retry_at, entry.refused_at + 90_000);
    assert.equal(stand.roleAsks.length, 1);
    assert.equal(stand.last.verified, !portal);
  }
);

test("a signed request that goes through shows that a sign-in nothing proved yet works", async () => {
  const { aws, run } = await setUp();
  const exit = await run(
    Effect.gen(function* firstUse() {
      yield* signIn(aws);
      const before = yield* findAccount("aws", "work");
      yield* requestLive.handler({
        method: "POST",
        path: "/mcp",
        service: "aws",
        sign: {
          account_id: "123456789012",
          origin: "mcp",
          role: "ReadOnly",
          wait_seconds: 5,
        },
      });
      return [before, yield* findAccount("aws", "work")] as const;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [before, after] = exit.value;
  assert.equal(before.proved_at, undefined);
  assert.ok(after.proved_at !== undefined);
});

test("a signed request that goes through takes back what the portal said against the account", async () => {
  const { aws, run, world } = await setUp();
  const exit = await run(
    Effect.gen(function* takenBack() {
      yield* signIn(aws);
      const at = "2026-01-01T00:00:00.000Z";
      world.changeAccount("aws", "work", (stored) => ({
        ...stored,
        first_no: { at, of: "account" },
        last_error: { args: { service: aws.id }, id: "check.refused" },
      }));
      const before = yield* findAccount("aws", "work");
      yield* requestLive.handler({
        method: "POST",
        path: "/mcp",
        service: "aws",
        sign: {
          account_id: "123456789012",
          origin: "mcp",
          role: "ReadOnly",
          wait_seconds: 5,
        },
      });
      return [before, yield* findAccount("aws", "work")] as const;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [before, after] = exit.value;
  assert.equal(before.last_error?.id, "check.refused");
  assert.equal(after.last_error, undefined);
  assert.equal(after.first_no, undefined);
});

test("a signed change that was cut off may have been made, and a signed read says nothing of it", async () => {
  const { aws, run } = await setUp();
  const asked = {
    method: "POST",
    path: "/gone",
    service: "aws",
    sign: {
      account_id: "123456789012",
      origin: "mcp",
      role: "ReadOnly",
      wait_seconds: 5,
    },
  } as const;
  const exit = await run(
    Effect.gen(function* cutOff() {
      yield* signIn(aws);
      return [
        yield* Effect.exit(requestLive.handler(asked)),
        yield* Effect.exit(requestLive.handler({ ...asked, reads: true })),
      ] as const;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [changed, read] = exit.value.map(failure);
  assert.match(
    String(changed),
    /the connection broke off\. Nobody can tell whether the change was made/u
  );
  assert.equal(read?._tag, "ServiceUnavailable");
  assert.doesNotMatch(String(read), /change/u);
});

/** AWS where nobody takes a connection for `/mcp`. */
const nobodyThere: typeof fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.endsWith("/mcp")) {
    return await fetch(input, init);
  }
  throw new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
      syscall: "connect",
    }),
  });
};

test("a signed change nobody was there to take is marked as not sent", async () => {
  const { aws, run } = await setUp();
  const exit = await run(
    Effect.gen(function* refusedThere() {
      yield* signIn(aws);
      return yield* Effect.exit(
        requestLive
          .handler({
            method: "POST",
            path: "/mcp",
            service: "aws",
            sign: {
              account_id: "123456789012",
              origin: "mcp",
              role: "ReadOnly",
              wait_seconds: 5,
            },
          })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, nobodyThere))
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value);
  assert.ok(wasNotSent(failed), String(failed));
  assert.doesNotMatch(String(failed), /change/u);
});

test("a role the portal refuses is a 403 answer, and an undeclared header is refused before anything goes", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* refused() {
      yield* signIn(aws);
      const role = yield* requestLive.handler({
        method: "POST",
        path: "/mcp",
        service: "aws",
        sign: {
          account_id: "123456789012",
          origin: "mcp",
          role: "NotAssigned",
          wait_seconds: 5,
        },
      });
      const header = yield* requestLive
        .handler({
          headers: { authorization: "Bearer mine" },
          method: "POST",
          path: "/mcp",
          service: "aws",
          sign: {
            account_id: "123456789012",
            origin: "mcp",
            role: "ReadOnly",
            wait_seconds: 5,
          },
        })
        .pipe(Effect.exit);
      const origin = yield* requestLive
        .handler({
          method: "POST",
          path: "/mcp",
          service: "aws",
          sign: {
            account_id: "123456789012",
            origin: "elsewhere",
            role: "ReadOnly",
            wait_seconds: 5,
          },
        })
        .pipe(Effect.exit);
      return { header, origin, role };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.role.status, 403);
  assert.equal(failure(exit.value.header)._tag, "RequestRefused");
  assert.equal(failure(exit.value.origin)._tag, "RequestRefused");
  // Neither refused request reached the signed origin.
  assert.equal(stand.last.body, "");
  assert.deepEqual(stand.roleAsks, ["NotAssigned"]);
});

test("removing the account signs it out at AWS", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(
    Effect.gen(function* remove() {
      yield* signIn(aws);
      yield* removeAccountLive.handler({ account: "work", service: "aws" });
      return yield* storedAccount({ account: "work", service: "aws" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isNone(exit.value));
  assert.deepEqual(stand.logouts, [stand.tokens[0]]);
});

test("a renewal of a device sign-in whose account is gone by the time AWS answers makes no account again", async () => {
  const { aws, run } = await setUp();
  const exit = await run(
    Effect.gen(function* removed() {
      yield* signIn(aws);
      const record = yield* storedAccount({ account: "work", service: "aws" });
      assert.ok(Option.isSome(record));
      yield* deleteAccount(record.value);
      // Signed in again as a renewal: the account it renews is gone when the sign-in saves.
      const signIns = yield* DeviceSignIns;
      const id = yield* signIns.begin(
        aws,
        "work",
        PORTAL_HOST,
        REGION,
        false,
        true
      );
      const last = yield* settled(id);
      const after = yield* storedAccount({ account: "work", service: "aws" });
      return { after, last };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(
    exit.value.last?._tag,
    "Failed",
    JSON.stringify(exit.value.last)
  );
  assert.ok(Option.isNone(exit.value.after), "the account is not made again");
});

/** Connect `work`, then sign it in again with `race` set before AWS answers. */
const renewedWhile = async (
  race: (world: World) => void,
  { aws, run, world }: Awaited<ReturnType<typeof setUp>>
) =>
  await run(
    Effect.gen(function* renewal() {
      yield* signIn(aws);
      const signIns = yield* DeviceSignIns;
      const id = yield* signIns.begin(
        aws,
        "work",
        PORTAL_HOST,
        REGION,
        false,
        true
      );
      // After the membership check, between the token's write and the record's.
      race(world);
      const last = yield* settled(id);
      const after = yield* storedAccount({ account: "work", service: "aws" });
      return { after, last };
    })
  );

test("a renewal of a device sign-in whose account is removed while it is saved makes none again, and keeps no token", async () => {
  const set = await setUp();
  const exit = await renewedWhile((world) => {
    removedAtTokenWrite(world, "aws", "work");
  }, set);
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, last } = exit.value;
  assert.ok(last?._tag === "Failed", JSON.stringify(last));
  assert.match(
    last.reason,
    /changed while this account was being signed in again/u
  );
  assert.ok(Option.isNone(after), "the account is not made again");
  // Its write was taken back, and only that: no grant is left under the name.
  assert.equal(set.world.secrets.get(tokenName("aws", "work")), DISCARDED);
});

test("a renewal of a device sign-in whose service is turned off while it is saved puts nothing back, and asks for a sign-in", async () => {
  const set = await setUp();
  const exit = await renewedWhile((world) => {
    narrowedAtTokenWrite(world, "aws", "work", "aws");
  }, set);
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, last } = exit.value;
  assert.ok(last?._tag === "Failed", JSON.stringify(last));
  assert.match(
    last.reason,
    /changed while this account was being signed in again/u
  );
  assert.ok(Option.isSome(after));
  assert.deepEqual(after.value.on, {});
  assert.equal(after.value.status, "needs_sign_in");
  // Its write was taken back, and only that: no grant is left under the name.
  assert.equal(set.world.secrets.get(tokenName("aws", "work")), DISCARDED);
});

/** The account removed and made again under its name by another sign-in, with its own grant. */
const madeAgainUnder = (world: World, service: string, account: string) => {
  world.changeAccount(service, account, (record) => ({
    ...record,
    account_id: "made-again",
    connected_at: "2026-01-01T00:00:00.000Z",
  }));
  const name = tokenName(service, account);
  const GrantJson = Schema.fromJsonString(Grant);
  const grant = Schema.decodeUnknownSync(GrantJson)(world.secrets.get(name));
  world.secrets.set(
    name,
    Schema.encodeSync(GrantJson)({ ...grant, account_id: "made-again" })
  );
};

test("a renewal of a device sign-in whose account is made again while its code waits renews none", async () => {
  const set = await setUp();
  const exit = await renewedWhile((world) => {
    madeAgainUnder(world, "aws", "work");
  }, set);
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, last } = exit.value;
  assert.ok(last?._tag === "Failed", JSON.stringify(last));
  assert.match(
    last.reason,
    /changed while this account was being signed in again/u
  );
  assert.ok(Option.isSome(after));
  assert.equal(after.value.account_id, "made-again");
});

test("a device sign-in account from before ids is given its id when a renewal of it begins", async () => {
  const { aws, run, world } = await setUp();
  const exit = await run(
    Effect.gen(function* olderAccount() {
      yield* signIn(aws);
      world.changeAccount("aws", "work", (record) => {
        const { account_id: _id, ...older } = record;
        return older;
      });
      yield* (yield* DeviceSignIns).begin(
        aws,
        "work",
        PORTAL_HOST,
        REGION,
        false,
        true
      );
      return yield* storedAccount({ account: "work", service: "aws" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isSome(exit.value));
  assert.ok(exit.value.value.account_id !== undefined);
});

test("only a signed API request for JSON reads a token refusal in a 200", async () => {
  const { aws, run, stand } = await setUp();
  const ask = (accept: string, answer: "json" | "base64") =>
    requestLive.handler({
      accept,
      answer,
      method: "GET",
      path: "/refusal",
      service: aws.id,
      sign: {
        account_id: "123456789012",
        origin: "mcp",
        role: "ReadOnly",
        wait_seconds: 30,
      },
    });
  const exit = await run(
    Effect.gen(function* signedRefusal() {
      yield* signIn({
        ...aws,
        api: {
          ...aws.api,
          token_refused: { field: "error", values: ["invalid_auth"] },
        },
      });
      return [
        (yield* ask("application/json", "json")).status,
        (yield* ask("text/plain", "json")).status,
        (yield* ask("application/jsonx", "json")).status,
        (yield* ask("application/json", "base64")).status,
      ];
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(stand.last.verified, true);
  assert.deepEqual(exit.value, [401, 200, 200, 200]);
});

test("a signed request that AWS sends to another host says nowhere where", async () => {
  const { aws, run } = await setUp();
  const exit = await run(
    Effect.gen(function* signedMoved() {
      yield* signIn(aws);
      return yield* requestLive.handler({
        method: "GET",
        path: "/moved",
        service: aws.id,
        sign: {
          account_id: "123456789012",
          origin: "mcp",
          role: "ReadOnly",
          wait_seconds: 30,
        },
      });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status, 307);
  assert.equal(exit.value.body, null);
  assert.equal(exit.value.headers?.location, undefined);
  assert.doesNotMatch(JSON.stringify(exit.value), /files\.example|part=7/u);
});

test("a signed answer in bytes says that something in it was changed", async () => {
  const { aws, run } = await setUp();
  const ask = requestLive.handler({
    answer: "base64",
    method: "GET",
    path: "/refusal",
    service: aws.id,
    sign: {
      account_id: "123456789012",
      origin: "mcp",
      role: "ReadOnly",
      wait_seconds: 30,
    },
  });
  const exit = await run(
    Effect.gen(function* signedBytes() {
      yield* signIn(aws);
      const plain = yield* ask;
      yield* services.set(aws.id, {
        ...aws,
        api: { ...aws.api, withhold: ["error"] },
      });
      return { changed: yield* ask, plain };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { changed, plain } = exit.value;
  assert.equal("blanked" in plain, false);
  assert.equal(changed.blanked, true);
  assert.match(
    Buffer.from(String(changed.body), "base64").toString(),
    /\[withheld\]/u
  );
});

/** Every request as a machine without a network answers it. */
const offline: typeof fetch = async () => {
  await Promise.resolve();
  throw new TypeError("fetch failed", {
    cause: Object.assign(new Error("no route"), { code: "ENETUNREACH" }),
  });
};

test("a start on a server without a network ends its attempt in words the row has", async () => {
  const { aws, run } = await setUp();
  const result = await run(
    Effect.gen(function* withoutNetwork() {
      yield* services.set(aws.id, aws);
      const { attempt } = yield* posted({
        account: "work",
        region: REGION,
        service: aws.id,
        site: PORTAL_HOST,
      });
      const answer = yield* expectEnded(attempt, aws.id, {
        key: "check.offline",
      });
      assert.ok(answer.state === "failed");
      assert.match(
        attemptWords(answer.reason.key, "AWS"),
        /couldn't reach the network, so the AWS sign-in did not start/u
      );
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, offline))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("the original link learns that the portal was refused before a device was issued", async () => {
  const { aws, run } = await setUp();
  const result = await run(
    Effect.gen(function* refusedSite() {
      yield* services.set(aws.id, aws);
      const { attempt, page } = yield* posted({
        account: "work",
        region: REGION,
        service: aws.id,
        site: "bad address",
      });
      assert.equal(page.status_code, 502);
      const answer = yield* expectEnded(attempt, aws.id, {
        key: "sites.not-a-site",
      });
      assert.equal(answer.state, "failed");
      assert.ok(!answer.reason.text.includes("bad address"));
    })
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

for (const decline of [true, false]) {
  test(`the device poll reports ${decline ? "decline" : "success"} to the original link`, async () => {
    const { aws, run, stand } = await setUp();
    if (decline) {
      stand.answer = "decline";
    }
    const result = await run(
      Effect.gen(function* deviceLinkStatus() {
        yield* services.set(aws.id, aws);
        const { attempt, page } = yield* posted({
          account: "work",
          region: REGION,
          service: aws.id,
          site: PORTAL_HOST,
        });
        yield* expectWaiting(attempt, aws.id);
        const device = new URL(page.headers?.location ?? "").searchParams.get(
          "device"
        );
        assert.ok(device !== null);
        yield* settled(device);
        yield* expectEnded(
          attempt,
          aws.id,
          decline ? { key: "device-sign-in.declined" } : { account: "work" }
        );
      })
    );
    assert.ok(Exit.isSuccess(result), String(result));
  });
}
