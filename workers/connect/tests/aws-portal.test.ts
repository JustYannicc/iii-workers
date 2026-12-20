// An AWS access portal as a person pastes it: the start URL in any of the forms AWS documents
// (https://docs.aws.amazon.com/singlesignon/latest/userguide/howtochangeURL.html, and the
// dual-stack and IPv4 regional forms on
// https://docs.aws.amazon.com/singlesignon/latest/userguide/multi-region-workforce-access.html),
// read into the portal's host, the start URL connect starts the device sign-in with, and the
// Region when the URL carries one. Synthetic portals only.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { onTestFinished, test } from "vitest";

import { services, storedAccount } from "../src/accounts.ts";
import { portalOf } from "../src/aws-portal.ts";
import type { Service } from "../src/contracts.ts";
import { isCenter } from "../src/contracts.ts";
import { startDeviceSignIn } from "../src/device-route.ts";
import { DeviceSignIns } from "../src/device-sign-in.ts";
import type { DeviceState } from "../src/device-sign-in.ts";
import { isAwsLink } from "../src/identity-center.ts";
import { startAwsStandIn } from "./aws-stand-in.ts";
import type { AwsStandIn } from "./aws-stand-in.ts";
import { makeWorld, open } from "./harness.ts";

const CLASSIC = "d-0123456789.awsapps.com";
const DUAL_STACK = "ssoins-1234567890abcdef.portal.eu-west-1.app.aws";
const REGIONAL = "ssoins-1234567890abcdef.eu-west-1.portal.amazonaws.com";

test("a classic or aliased start URL is read into its host and its /start URL, with no Region", () => {
  for (const given of [
    `https://${CLASSIC}/start`,
    `https://${CLASSIC}/start/`,
    `https://${CLASSIC}/start#/`,
    `https://${CLASSIC}/start/#/?tab=accounts`,
    `  https://${CLASSIC.toUpperCase()}/START  `,
    `${CLASSIC}/start`,
    CLASSIC,
  ]) {
    assert.deepEqual(
      portalOf(given),
      { host: CLASSIC, startUrl: `https://${CLASSIC}/start` },
      given
    );
  }
  assert.deepEqual(portalOf("https://my-company.awsapps.com/start"), {
    host: "my-company.awsapps.com",
    startUrl: "https://my-company.awsapps.com/start",
  });
});

test("a dual-stack or IPv4 regional start URL gives its Region, and starts at the bare portal", () => {
  for (const host of [DUAL_STACK, REGIONAL]) {
    for (const given of [`https://${host}`, `https://${host}/`, host]) {
      assert.deepEqual(
        portalOf(given),
        { host, region: "eu-west-1", startUrl: `https://${host}` },
        given
      );
    }
  }
});

test("anything that is not an https portal address is not a portal", () => {
  for (const given of [
    "",
    "   ",
    "not a portal",
    `http://${CLASSIC}/start`,
    `https://${CLASSIC}/other`,
    `https://${CLASSIC}/start?next=https://example.com`,
    `https://someone@${CLASSIC}/start`,
    `https://${CLASSIC}:8443/start`,
    "https://localhost/start",
    "https://127.0.0.1/start",
    // check-public: allow-next-line a hex loopback address that must be refused
    "https://0x7f.1/start",
    "https://[::1]/start",
    // check-public: allow-next-line a one-label host that must be refused
    "https://awsapps/start",
    "ftp://d-0123456789.awsapps.com/start",
    `https://${CLASSIC}:443/start`,
    "https://example.com/start",
    "https://awsapps.com/start",
    "https://a.b.awsapps.com/start",
    `https://${DUAL_STACK}.example.com/`,
    "example.com",
    `https:///${CLASSIC}:443/start`,
    `https://${CLASSIC}/other/../start`,
    `https://${CLASSIC}/%73tart`,
    `https://${CLASSIC}./start`,
    `https://${CLASSIC}\\start`,
    `https://${CLASSIC}/start?`,
  ]) {
    assert.equal(portalOf(given), undefined, given);
  }
});

test("AWS's link for a dual-stack portal's device sign-in is shown", () => {
  for (const link of [
    `https://${DUAL_STACK}/#/device?user_code=WXYZ-1234`,
    // check-public: allow-next-line AWS's public dual-stack device page, with a sample code
    "https://device.sso.eu-west-1.api.aws/?user_code=WXYZ-1234",
  ]) {
    assert.equal(isAwsLink(link), true, link);
  }
  assert.equal(isAwsLink("https://app.aws.example.com/"), false);
});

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
    example: "example.awsapps.com",
    kind: "host",
    name: "AWS access portal URL",
    region: "Identity Center region",
  },
});

const setUp = async () => {
  const stand = await startAwsStandIn();
  const world = makeWorld({ oidc: () => stand.url });
  const opened = open(world);
  onTestFinished(async () => {
    await opened.close();
    await stand.close();
  });
  return { aws: describe(stand), stand, world, ...opened };
};

/** Sign `account` in through the device flow with the portal as pasted, the person approving at AWS. */
const signIn = (
  aws: Service,
  site: string,
  region: string | undefined,
  renew = false
) =>
  Effect.gen(function* signingIn() {
    yield* services.set(aws.id, aws);
    const signIns = yield* DeviceSignIns;
    const id = yield* signIns.begin(aws, "work", site, region, false, renew);
    let state: DeviceState | undefined = yield* signIns.state(id);
    while (state?._tag === "Waiting") {
      yield* Effect.yieldNow;
      state = yield* signIns.state(id);
    }
    const record = yield* storedAccount({ account: "work", service: "aws" });
    return { record, state };
  });

test("a pasted classic start URL signs in, the portal kept as its host", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(signIn(aws, `https://${CLASSIC}/start`, "us-east-1"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(
    exit.value.state?._tag,
    "Done",
    JSON.stringify(exit.value.state)
  );
  assert.deepEqual(stand.startUrls, [`https://${CLASSIC}/start`]);
  const { record } = exit.value;
  assert.ok(Option.isSome(record));
  assert.equal(record.value.site, CLASSIC);
  assert.equal(record.value.region, "us-east-1");
  assert.deepEqual(record.value.identity, {
    id: `https://${CLASSIC}/start`,
    name: CLASSIC,
  });
});

test("a pasted dual-stack start URL signs in with its own Region and no /start", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(signIn(aws, `https://${DUAL_STACK}/`, undefined));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(
    exit.value.state?._tag,
    "Done",
    JSON.stringify(exit.value.state)
  );
  assert.deepEqual(stand.startUrls, [`https://${DUAL_STACK}`]);
  const { record } = exit.value;
  assert.ok(Option.isSome(record));
  assert.equal(record.value.site, DUAL_STACK);
  assert.equal(record.value.region, "eu-west-1");
  // The account's identity keeps connect's one form for every portal.
  assert.deepEqual(record.value.identity, {
    id: `https://${DUAL_STACK}/start`,
    name: DUAL_STACK,
  });
});

test("a Region typed beside a start URL that names another is refused, and nothing starts", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(signIn(aws, `https://${REGIONAL}`, "us-east-1"));
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /names its own region/u);
  assert.deepEqual(stand.startUrls, []);
});

test("a link that is no portal is refused before anything starts", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(
    signIn(
      aws,
      `https://${CLASSIC}/start?next=https://example.com`,
      "us-east-1"
    )
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /AWS does not know that site/u);
  assert.deepEqual(stand.startUrls, []);
});

test("a start URL at a host that is not one of AWS's portal hosts is refused before anything starts", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(signIn(aws, "https://example.com/start", "us-east-1"));
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /AWS does not know that site/u);
  assert.deepEqual(stand.startUrls, []);
});

test("a bare host keeps today's rule: an organization's own domain still signs in with a region", async () => {
  const { aws, run, stand } = await setUp();
  const exit = await run(signIn(aws, "portal.example.com", "us-east-1"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.state?._tag, "Done");
  assert.deepEqual(stand.startUrls, ["https://portal.example.com/start"]);
});

test("a renewal of a regional portal saves the region its address names, over one saved before", async () => {
  const { aws, run, stand, world } = await setUp();
  const exit = await run(
    Effect.gen(function* renewing() {
      yield* signIn(aws, `https://${DUAL_STACK}`, undefined);
      // An account saved with another region than its portal's address names.
      world.changeAccount("aws", "work", (record) => ({
        ...record,
        region: "us-east-1",
      }));
      return yield* signIn(aws, DUAL_STACK, undefined, true);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(
    exit.value.state?._tag,
    "Done",
    JSON.stringify(exit.value.state)
  );
  const { record } = exit.value;
  assert.ok(Option.isSome(record));
  assert.equal(record.value.region, "eu-west-1");
  assert.deepEqual(stand.startUrls, [
    `https://${DUAL_STACK}`,
    `https://${DUAL_STACK}`,
  ]);
});

const BASE = "http://127.0.0.1:3111";

test("a sign-in link carrying a start URL shows the portal by its host before anything goes to AWS", async () => {
  const { aws, run, stand } = await setUp();
  assert.ok(isCenter(aws));
  const exit = await run(
    Effect.gen(function* confirming() {
      yield* services.set(aws.id, aws);
      return yield* startDeviceSignIn(
        BASE,
        aws,
        "work",
        { region: "us-east-1", site: `https://${CLASSIC}/start` },
        false
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(
    exit.value.body,
    /Sign in to AWS at https:\/\/d-0123456789\.awsapps\.com\?/u
  );
  assert.deepEqual(stand.startUrls, []);
});

test("a start URL that needs a region, sent without one, is refused and sent back to connect's form", async () => {
  const { aws, run, stand } = await setUp();
  assert.ok(isCenter(aws));
  const exit = await run(
    Effect.gen(function* starting() {
      yield* services.set(aws.id, aws);
      return yield* startDeviceSignIn(
        BASE,
        aws,
        "work",
        { site: `https://${CLASSIC}/start` },
        true
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(exit.value.body, /Say which region to use/u);
  // Try again goes to the form, where the region can be typed, not to a link with no field for it.
  assert.match(
    exit.value.body,
    /href="http:\/\/127\.0\.0\.1:3111\/connect#aws"/u
  );
  assert.deepEqual(stand.startUrls, []);
});
