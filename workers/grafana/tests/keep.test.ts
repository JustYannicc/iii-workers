// Invitations, contact points and tokens: the capability is the agent's, the credential never is.
import assert from "node:assert/strict";

import { refusedWith, wentTo } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  createInvite,
  createToken,
  keepContactPointSecrets,
  listContactPoints,
  listInvites,
  NeedsAnotherRoute,
  NotWhatWasApproved,
  revokeInvite,
  ServiceRefused,
} from "../src/contracts.ts";
import { gated, once } from "./gate.ts";
import { answering, grafana, ok } from "./harness.ts";

const CODE = "Jx8kq2LmZ";
const invites = ok([
  {
    code: CODE,
    createdOn: "2026-12-08T09:00:00Z",
    email: "Ada@example.com",
    emailSent: true,
    invitedByLogin: "admin",
    name: "Ada",
    role: "Editor",
    status: "SignUpStarted",
    url: `https://grafana.example.com/invite/${CODE}`,
  },
  // Invited a second time, with a code that would be two parts of a path.
  { code: "a/b", email: "ada@example.com", role: "Viewer" },
  {
    code: "other",
    email: "grace@example.com",
    role: "Viewer",
    url: "https://grafana.example.com/invite/other",
  },
]);

test("pending invitations are listed without their codes or links", async () => {
  const { run } = grafana({ "GET /api/org/invites": invites });
  const result = await run(call(listInvites, {}));
  assert.ok(result._tag === "Success");
  assert.doesNotMatch(JSON.stringify(result.success), /Jx8kq2LmZ|invite\//u);
  assert.deepEqual(result.success.invites[0], {
    created: "2026-12-08T09:00:00Z",
    email: "Ada@example.com",
    emailSent: true,
    invitedBy: "admin",
    name: "Ada",
    role: "Editor",
  });
});

/** Grafana with these invitations, answering each withdrawal with a status of its own. */
const withdrawing = async (email: string, statuses: readonly number[]) => {
  const left = [...statuses];
  const { run, sent } = answering((one) => {
    if (one.method === "GET") {
      return invites;
    }
    const status = left.shift() ?? 200;
    return { body: { message: `Invite ${CODE}` }, status };
  }, gated);
  const result = await run(once(revokeInvite, { account: "ops", email }));
  return { paths: sent.map(wentTo), result };
};

test("withdrawing takes every open invitation of an address, in any case, and no other", async () => {
  const { paths, result } = await withdrawing("ada@EXAMPLE.com", []);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { revoked: 2 });
  assert.deepEqual(paths, [
    "GET /api/org/invites",
    `PATCH /api/org/invites/${CODE}/revoke`,
    "PATCH /api/org/invites/a%2Fb/revoke",
  ]);
});

test("an address without an open invitation changes nothing, and nothing of the others is said", async () => {
  const { paths, result } = await withdrawing("bo@example.com", []);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.equal(result.failure.reason, "not_found");
  assert.match(result.failure.message, /Nothing was changed: the invitation/u);
  assert.deepEqual(paths, ["GET /api/org/invites"]);
});

test("a withdrawal Grafana refuses is a failure, without the invitation's code", async () => {
  for (const statuses of [[403], [200, 500]]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another
    const { result } = await withdrawing("ada@example.com", statuses);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceRefused
    );
    assert.equal(result.failure.status, statuses.at(-1));
    assert.ok(!JSON.stringify(result.failure).includes(CODE));
    assert.ok(!result.failure.message.includes(CODE));
  }
});

/** Why inviting somebody failed that Grafana answers with this status. */
const refusedInvite = async (status: number, message: string) => {
  const { run } = grafana(
    { "POST /api/org/invites": { body: { message }, status } },
    gated
  );
  const result = await run(
    once(createInvite, { email: "ada@example.com", role: "Viewer" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), { code: "other", status });
  assert.ok(!result.failure.message.includes(message));
  return result.failure.reason;
};
const LOOK =
  /the organisation's users \(grafana::api::get of \/api\/org\/users\) and at its open invitations \(grafana::invites::list\)/u;

test("an invitation refused with 412 says that they may be a member already, or the invitation kept", async () => {
  const reason = await refusedInvite(412, "SMTP not configured");
  assert.match(reason, /in the organisation already, with the role they had/u);
  assert.match(reason, /kept the invitation unsent/u);
  assert.match(reason, LOOK);
});

test("an invitation refused with 500 says that they may be in the organisation with this role", async () => {
  const reason = await refusedInvite(500, "Failed to send email");
  assert.match(reason, /look before sending it again\. The mail may/u);
  assert.match(reason, /may be in the organisation now, with this role/u);
  assert.match(reason, /the invitation may be kept unsent/u);
  assert.match(reason, LOOK);
});

test("an invitation refused for the account's role says nothing of what is left", async () => {
  const reason = await refusedInvite(403, "Permission denied");
  assert.doesNotMatch(reason, /invitation/u);
});

test("only an email address can be invited, so nothing is made that could not be sent", async () => {
  const { run, sent } = grafana({});
  const result = await run(
    call(createInvite, { email: "ada", role: "Viewer" })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("contact points come with their secrets null and named", async () => {
  const { run, sent } = grafana({
    "GET /api/v1/provisioning/contact-points": ok([
      {
        disableResolveMessage: false,
        name: "ops-slack",
        settings: {
          http_config: {
            oauth2: { client_id: "id", client_secret: "[REDACTED]" },
          },
          recipient: "#ops",
          url: "[REDACTED]",
        },
        type: "slack",
        uid: "cp1",
      },
    ]),
  });
  const result = await run(call(listContactPoints, { name: "ops-slack" }));
  assert.deepEqual(sent[0]?.query, { name: "ops-slack" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.contactPoints, [
    {
      disableResolveMessage: false,
      name: "ops-slack",
      secretFields: ["http_config.oauth2.client_secret", "url"],
      settings: {
        http_config: { oauth2: { client_id: "id", client_secret: null } },
        recipient: "#ops",
        url: null,
      },
      type: "slack",
      uid: "cp1",
    },
  ]);
});

test("a contact point's secrets, addresses and headers are null and named, at any depth", async () => {
  const { run } = grafana({
    "GET /api/v1/provisioning/contact-points": ok([
      {
        name: "chat",
        settings: {
          apiUrl: "https://sms.example.com/k5",
          brokerUrl: "tcp://mq.example.com",
          endpointUrl: "https://chat.example.com/k6",
          forward: "https://ada:pw@example.com/x",
          headers: { "X-Key": "k2" },
          hooks: [{ title: "a", webhook_url: "https://chat.example.com/k4" }],
          http_config: {
            http_headers: { Authorization: { value: "k3" } },
            proxy_config: {
              proxy_connect_header: { "Proxy-Authorization": ["Basic k7"] },
            },
          },
          kafkaRestProxy: "http://kafka.example.com",
          message: "Look",
          password: "",
          url: "https://chat.example.com/k1",
        },
        type: "teams",
        uid: "cp2",
      },
    ]),
  });
  const result = await run(call(listContactPoints, {}));
  assert.ok(result._tag === "Success");
  const [point] = result.success.contactPoints;
  assert.deepEqual(point?.settings, {
    apiUrl: null,
    brokerUrl: null,
    endpointUrl: null,
    forward: null,
    headers: { "X-Key": null },
    hooks: [{ title: "a", webhook_url: null }],
    http_config: {
      http_headers: { Authorization: { value: null } },
      proxy_config: { proxy_connect_header: { "Proxy-Authorization": [null] } },
    },
    kafkaRestProxy: null,
    message: "Look",
    password: "",
    url: null,
  });
  assert.deepEqual(point?.secretFields.toSorted(), [
    "apiUrl",
    "brokerUrl",
    "endpointUrl",
    "forward",
    "headers.X-Key",
    "hooks.0.webhook_url",
    "http_config.http_headers.Authorization.value",
    "http_config.proxy_config.proxy_connect_header.Proxy-Authorization.0",
    "kafkaRestProxy",
    "url",
  ]);
});

test("keeping secrets and making a token wait for connect's secret store, and send nothing", async () => {
  const { run, sent } = grafana({});
  const results = await Promise.all([
    run(call(keepContactPointSecrets, { uid: "cp1" })),
    run(call(createToken, { name: "ci", serviceAccount: 4 })),
  ]);
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
    );
    assert.match(result.failure.route, /secret store/u);
  }
  assert.deepEqual(sent, []);
});
