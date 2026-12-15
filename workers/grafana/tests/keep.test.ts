// Invitations, contact points and tokens: the capability is the agent's, the credential never is.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiGet,
  apiSend,
  createInvite,
  createToken,
  keepContactPointSecrets,
  listContactPoints,
  listInvites,
  NeedsAnotherRoute,
  revokeInvite,
  ServiceRefused,
} from "../src/contracts.ts";
import { grafana, ok } from "./harness.ts";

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

test("an invitation is always emailed, and the answer is Grafana's message", async () => {
  const { run, sent } = grafana({
    "POST /api/org/invites": ok({ message: "Sent invite to ada@example.com" }),
  });
  const result = await run(
    call(createInvite, { email: "ada@example.com", role: "Editor" })
  );
  assert.deepEqual(sent[0]?.body, {
    loginOrEmail: "ada@example.com",
    role: "Editor",
    sendEmail: true,
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.message, "Sent invite to ada@example.com");
});

test("withdrawing an invitation waits for connect to mask its code, and sends nothing", async () => {
  const { run, sent } = grafana({ "GET /api/org/invites": invites });
  const result = await run(call(revokeInvite, { email: "ada@example.com" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
  );
  assert.match(result.failure.route, /masked/u);
  assert.deepEqual(sent, []);
});

test("an invitation Grafana could not email fails saying it may be kept unsent", async () => {
  const { run } = grafana({
    "POST /api/org/invites": {
      body: {
        message:
          "SMTP not configured, check your grafana.ini config file's [smtp] section",
      },
      status: 412,
    },
  });
  const result = await run(
    call(createInvite, { email: "ada@example.com", role: "Viewer" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 412,
  });
  assert.match(result.failure.reason, /kept the invitation unsent/u);
  assert.ok(!result.failure.message.includes("SMTP"));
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

test("listing a service account's tokens is a read; making one through the API is refused", async () => {
  const { run, sent } = grafana({
    "GET /api/serviceaccounts/4/tokens": ok([{ id: 1, name: "ci" }]),
  });
  const listed = await run(
    call(apiGet, { path: "/api/serviceaccounts/4/tokens" })
  );
  const made = await run(
    call(apiSend, { method: "POST", path: "/api/serviceaccounts/4/tokens" })
  );
  assert.equal(listed._tag, "Success");
  assert.equal(made._tag, "Failure");
  assert.equal(sent.length, 1);
});
