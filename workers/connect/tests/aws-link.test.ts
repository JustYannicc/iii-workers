// The page AWS sends a person to in a device sign-in: every form AWS hands out or documents opens
// with the code filled in, anything else starts nothing, the log names the refused host without
// the portal's name, and the person is told what really went wrong. The shapes are AWS's own: the
// sign-in platform's as people report it since autumn 2026, the portal's as AWS's public Builder ID
// portal answers, the first device page's as the API reference has it.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { FetchHttpClient } from "effect/http";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { deviceLink, refusedLink } from "../src/aws-link.ts";
import { DeviceSignIns } from "../src/device-sign-in.ts";
import { describeAws, startAwsStandIn } from "./aws-stand-in.ts";
import { makeWorld, open } from "./harness.ts";

const CODE = "WXYZ-1234";
const PORTAL = "acme-portal.awsapps.com";
const START = `https://${PORTAL}/start`;
/** As long as AWS's own, about 390 characters after the prefix. */
const REFERENCE = "Ab0-_".repeat(78);
const REQUEST = `urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3A${REFERENCE}`;
const PLATFORM = `/platform/authorize?request_uri=${REQUEST}&identitystore_id=d-1234567890`;

// check-public: allow-next-line AWS's public sign-in platform, the same address for everyone
const SIGN_IN = "https://us-east-1.signin.aws/platform/authorize";

/** Links AWS hands out that connect shows as they are, by what they are. */
const AS_GIVEN: readonly string[] = [
  // The sign-in platform, in each partition's domains.
  `${SIGN_IN}?request_uri=${REQUEST}&identitystore_id=d-1234567890`,
  `https://eu-central-1.sso.signin.aws${PLATFORM}`,
  `https://eu-west-1.signin.aws.amazon.com${PLATFORM}`,
  `https://signin.aws.amazon.com${PLATFORM}`,
  `https://us-gov-west-1.signin-fips.amazonaws-us-gov.com${PLATFORM}`,
  `https://us-gov-west-1.sso.signin.amazonaws-us-gov.com${PLATFORM}`,
  `https://cn-north-1.sso.signin.amazonaws.cn${PLATFORM}`,
  `https://eusc-de-east-1.signin.amazonaws-eusc.eu${PLATFORM}`,
  `https://signin.amazonaws-eusc.eu${PLATFORM}`,
  `${SIGN_IN}?request_uri=urn:ietf:params:oauth:request_uri:${REFERENCE}`,
  // Access portals.
  `https://view.awsapps.com/start/#/device?user_code=${CODE}`,
  `https://${PORTAL}/start#/device?user_code=${CODE}`,
  `https://ssoins-1234567890abcdef.us-east-1.portal.amazonaws.com/#/device?user_code=${CODE}`,
  // check-public: allow-next-line AWS's documented form of a dual-stack portal, with a made-up id
  `https://ssoins-1234567890abcdef.portal.eu-west-1.app.aws/#/device?user_code=${CODE}`,
  `https://start.us-gov-home.awsapps.com/directory/acme#/device?user_code=${CODE}`,
  `https://start.us-gov-west-1.us-gov-home.awsapps.com/directory/acme#/device?user_code=${CODE}`,
  `https://start.home.awsapps.cn/directory/acme#/device?user_code=${CODE}`,
  `https://ssoins-1234567890abcdef.eusc-de-east-1.portal.amazonaws.eu/#/device?user_code=${CODE}`,
  `https://ssoins-1234567890abcdef.portal.eusc-de-east-1.app.amazonwebservices.eu/#/device?user_code=${CODE}`,
  // The first device page.
  `https://device.sso.us-east-1.amazonaws.com/?user_code=${CODE}`,
  // check-public: allow-next-line AWS's public dual-stack device page, with a sample code
  `https://device.sso.eu-west-1.api.aws/?user_code=${CODE}`,
  `https://device.sso.cn-northwest-1.amazonaws.com.cn/?user_code=${CODE}`,
  `https://device.sso.cn-northwest-1.amazonaws.cn/?user_code=${CODE}`,
];

test("every form of link AWS hands out opens AWS's page with the code filled in", () => {
  for (const link of AS_GIVEN) {
    assert.equal(deviceLink(link, CODE), link);
  }
});

test("a page AWS names without a code gets the code connect was given", () => {
  assert.equal(
    deviceLink("https://view.awsapps.com/start/#/device", CODE),
    `https://view.awsapps.com/start/#/device?user_code=${CODE}`
  );
  assert.equal(
    deviceLink("https://device.sso.us-east-1.amazonaws.com", CODE),
    `https://device.sso.us-east-1.amazonaws.com/?user_code=${CODE}`
  );
});

test("nothing else of a link of AWS's is passed on", () => {
  assert.equal(
    deviceLink(
      `${SIGN_IN}?next=https://elsewhere.example.com&request_uri=${REQUEST}#x`,
      CODE
    ),
    `${SIGN_IN}?request_uri=${REQUEST}`
  );
  assert.equal(
    deviceLink(
      `https://view.awsapps.com/start/?x=1#/device?user_code=OTHER&next=x`,
      CODE
    ),
    `https://view.awsapps.com/start/#/device?user_code=${CODE}`
  );
  assert.equal(
    deviceLink(
      "https://device.sso.us-east-1.amazonaws.com/other?x=1#frag",
      CODE
    ),
    `https://device.sso.us-east-1.amazonaws.com/?user_code=${CODE}`
  );
});

/** An address with a user or a port in it, as a link that leads elsewhere may carry one. */
const withPart = (
  address: string,
  part: "port" | "username",
  value: string
) => {
  const url = new URL(address);
  url[part] = value;
  return url.href;
};

test("a link that is not one of AWS's sign-in pages gives none", () => {
  const good = `${SIGN_IN}?request_uri=${REQUEST}&identitystore_id=d-1234567890`;
  for (const link of [
    "not an address",
    good.replace("https:", "http:"),
    withPart(good, "port", "8443"),
    withPart(good, "username", "someone"),
    good.replace("signin.aws", "signin.aws.example.com"),
    good.replace("signin.aws", "notsignin.aws"),
    good.replace("us-east-1", "evil.us-east-1"),
    good.replace("authorize", "logout"),
    good.replace(REQUEST, "https://elsewhere.example.com"),
    good.replace(REFERENCE, ""),
    good.replace(REFERENCE, "a%26next%3Dx"),
    `${good}&request_uri=${REQUEST}`,
    good.replace("d-1234567890", "d-1%26x"),
    SIGN_IN,
    // Anyone can have a bucket or a balancer at amazonaws.com.
    `https://someone.s3.amazonaws.com/?user_code=${CODE}`,
    `https://device.sso.us-east-1.amazonaws.com.example.com/?user_code=${CODE}`,
    `https://device.example.com/?user_code=${CODE}`,
    `https://view.awsapps.com/other/#/device?user_code=${CODE}`,
    `https://view.awsapps.com/start/#/elsewhere?user_code=${CODE}`,
    "https://view.awsapps.com/start/",
    `https://awsapps.com.example.com/start/#/device?user_code=${CODE}`,
  ]) {
    assert.equal(deviceLink(link, CODE), undefined, link);
  }
});

test("a code that is not a user code gives no link", () => {
  for (const code of ["", "AAAA BBBB", "AAAA&next=x", "-A", "A".repeat(33)]) {
    for (const link of AS_GIVEN) {
      assert.equal(deviceLink(link, code), undefined, code);
    }
  }
});

test("the log names a refused link's host, never the portal, its path or the code", () => {
  const unknown = "not a sign-in host connect knows";
  const part = "a path or query connect does not know there";
  for (const [link, said] of [
    [
      `https://eu-west-1.login.example.com/x?c=${CODE}`,
      "eu-west-1.login.example.com",
    ],
    [
      `https://acme-portal.portal.example.com/#/${CODE}`,
      "*.portal.example.com",
    ],
    ["https://my-team-1.example.com/", "*.example.com"],
    ["https://d-1234567890.portal.example.com/", "*.portal.example.com"],
  ] as const) {
    assert.equal(refusedLink(link, START), `host ${said}, ${unknown}`);
  }
  // Another portal than the one entered, its alias a word of AWS's or shaped like a region.
  for (const alias of ["login", "us-east-1"]) {
    assert.equal(
      refusedLink(`https://${alias}.awsapps.com/x`, START),
      `host *.awsapps.com, ${part}`
    );
  }
  assert.equal(
    refusedLink(`https://${PORTAL}/other`, START),
    `host *.awsapps.com, ${part}`
  );
  assert.equal(
    refusedLink(SIGN_IN.replace("https:", "http:"), START),
    "host us-east-1.signin.aws, not plain https"
  );
  // An organization's own domain is its name.
  assert.equal(
    refusedLink("https://login.acme.com/", "https://sso.acme.com/start"),
    `host login.*.com, ${unknown}`
  );
  assert.equal(refusedLink("nothing", START), "it is not an address");
});

const setUp = async (oidc?: string) => {
  const stand = await startAwsStandIn();
  const lines: string[] = [];
  const world = makeWorld({
    oidc: () => oidc ?? stand.url,
    onLog: (_level, message) => {
      lines.push(message);
    },
  });
  const opened = open(world);
  onTestFinished(async () => {
    await opened.close();
    await stand.close();
  });
  const aws = describeAws(stand);
  const start = Effect.gen(function* start() {
    yield* services.set(aws.id, aws);
    const signIns = yield* DeviceSignIns;
    const id = yield* signIns.begin(aws, "work", PORTAL, "us-east-1");
    return yield* signIns.state(id);
  });
  return {
    lines,
    start: async (send?: typeof fetch) =>
      await opened.run(
        send === undefined
          ? start
          : start.pipe(Effect.provideService(FetchHttpClient.Fetch, send))
      ),
    stand,
  };
};

test("a sign-in AWS answers with its sign-in platform's link starts, and shows link and code", async () => {
  const { stand, start } = await setUp();
  stand.link = `${SIGN_IN}?request_uri=${REQUEST}&identitystore_id=d-1234567890`;
  stand.page = stand.link;
  const exit = await start();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(exit.value?._tag === "Waiting", JSON.stringify(exit.value));
  assert.equal(exit.value.link, stand.link);
  assert.equal(exit.value.code, CODE);
});

test("a refused link is said to be iii's fault, and its host is in the log without the portal", async () => {
  const { lines, stand, start } = await setUp();
  stand.link = `https://acme-portal.portal.example.com/secret-path?user_code=${CODE}`;
  stand.page = stand.link;
  const exit = await start();
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /This is a fault in iii/u);
  assert.doesNotMatch(String(exit), /portal and region|example\.com/u);
  const log = lines.join("\n");
  assert.match(
    log,
    /refused: host \*\.portal\.example\.com, not a sign-in host/u
  );
  assert.doesNotMatch(log, /acme|secret-path|WXYZ/u);
});

const ENTERED = /Check both and try again/u;
const REFUSED = /without naming the access portal or region/u;
const TROUBLE = /AWS had trouble starting/u;

// Only a refusal of the request that carries the portal says to check it.
for (const [at, status, code, said] of [
  ["/device_authorization", 400, "invalid_request", ENTERED],
  ["/device_authorization", 401, "invalid_client", REFUSED],
  ["/device_authorization", 400, "unauthorized_client", REFUSED],
  ["/device_authorization", 400, "ThrottlingException", REFUSED],
  ["/device_authorization", 403, "", REFUSED],
  ["/device_authorization", 302, "", REFUSED],
  ["/device_authorization", 400, "slow_down", TROUBLE],
  ["/device_authorization", 503, "server_error", TROUBLE],
  ["/client/register", 400, "invalid_client_metadata", REFUSED],
  ["/client/register", 400, "invalid_request", REFUSED],
  ["/client/register", 400, "slow_down", TROUBLE],
  ["/client/register", 429, "slow_down", TROUBLE],
] as const) {
  test(`AWS answering ${at} with ${status} ${code} is said as what it is`, async () => {
    const { stand, start } = await setUp();
    stand.refusal = { at, code, status };
    assert.match(String(await start()), said);
  });
}

test("the link with the code filled in goes first, and the other stands in for one connect does not know", async () => {
  const { lines, stand, start } = await setUp();
  const portal = `https://view.awsapps.com/start/#/device?user_code=${CODE}`;
  stand.link = `${SIGN_IN}?flow=device&request_uri=${REQUEST}`;
  stand.page = "https://view.awsapps.com/start/#/device";
  const first = await start();
  assert.ok(Exit.isSuccess(first) && first.value?._tag === "Waiting");
  assert.equal(first.value.link, `${SIGN_IN}?request_uri=${REQUEST}`);
  // That something was left out is logged, never what.
  assert.match(lines.join("\n"), /shown without 1 of its parts/u);
  stand.link = `https://login.example.com/?user_code=${CODE}`;
  const second = await start();
  assert.ok(Exit.isSuccess(second) && second.value?._tag === "Waiting");
  assert.equal(second.value.link, portal);
  // The link shown is whole: nothing is said of the one that was not.
  lines.length = 0;
  stand.link = portal;
  stand.page = `${SIGN_IN}?flow=device&request_uri=${REQUEST}`;
  assert.ok(Exit.isSuccess(await start()));
  assert.deepEqual(lines, []);
});

test("the log names the host of each of AWS's links when both are refused", async () => {
  const { lines, stand, start } = await setUp();
  stand.link = "https://eu-west-1.login.example.com/x?c=1";
  stand.page = `https://${PORTAL}/start/`;
  assert.ok(Exit.isFailure(await start()));
  assert.match(
    lines.join("\n"),
    /host eu-west-1\.login\.example\.com, .*; host \*\.awsapps\.com, /u
  );
});

test("a region AWS does not answer in is said as that", async () => {
  // Nothing listens on port 1.
  const { start } = await setUp("http://127.0.0.1:1");
  const exit = await start();
  assert.match(String(exit), /could not be reached in that region/u);
});

test("a server without a network cannot tell the person that AWS answered", async () => {
  const { start } = await setUp();
  const exit = await start(async () => {
    await Promise.resolve();
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error("no route"), { code: "ENETUNREACH" }),
    });
  });
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit), /This server couldn't reach the network/u);
  assert.doesNotMatch(String(exit), /AWS answered|fault in iii|region/u);
});
