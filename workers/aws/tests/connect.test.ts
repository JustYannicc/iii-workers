// The worker against connect's own stand-in (connect/testing): connect takes the description as
// it would on an engine, and every request the worker sends meets connect's rules for it (the
// portal on the sign-in's address, the MCP server only as the signed origin the description
// names, only the protocol headers it declares). The approvals and the rest are in the other
// files, on a stand-in that also plays approval-gate and the harness.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Layer, Schema } from "effect";
import { call } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { test } from "vitest";

import { SCOPE } from "../src/choices.ts";
import { description } from "../src/connect.ts";
import { checkAccess, listAccounts } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

const worker = functions.pipe(
  Layer.provide(
    settings.of({
      check_every_hours: 6,
      production_words: ["prod", "production"],
      tool_call_minutes: 1,
    })
  ),
  Layer.provide(keyValueStore({ scope: SCOPE }))
);

/** The JSON-RPC method a request to the MCP server carries. */
const methodOf = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.optionalKey(Schema.Int), method: Schema.String })
);

/** The access portal and AWS's MCP server, as AWS documents them, for one account and role. */
const aws = (sent: Sent): Answer => {
  if (sent.sign === undefined) {
    if (sent.path === "/assignment/accounts") {
      return {
        body: {
          accountList: [
            {
              accountId: "123456789012",
              accountName: "Sandbox",
              emailAddress: "root@example.com",
            },
          ],
        },
        status: 200,
      };
    }
    if (sent.path === "/assignment/roles") {
      return {
        body: {
          roleList: [{ accountId: "123456789012", roleName: "ReadOnly" }],
        },
        status: 200,
      };
    }
    return { body: { message: "not found" }, status: 404 };
  }
  const message = methodOf(sent.body);
  if (message._tag === "None") {
    return { body: { message: "not JSON-RPC" }, status: 400 };
  }
  const { id, method } = message.value;
  if (method === "initialize") {
    return {
      body: {
        id: id ?? null,
        jsonrpc: "2.0",
        result: { capabilities: { tools: {} }, protocolVersion: "2025-06-18" },
      },
      headers: { "mcp-session-id": "session-1" },
      status: 200,
    };
  }
  if (method === "notifications/initialized") {
    return { body: null, status: 202 };
  }
  return {
    body: {
      id: id ?? null,
      jsonrpc: "2.0",
      result: {
        tools: [{ name: "aws___run_script" }, { name: "aws___get_tasks" }],
      },
    },
    status: 200,
  };
};

test("the AWS row says where to find both values for device sign-in", () => {
  const source = description.connecting.site_from;
  assert.equal(
    source.url,
    "https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html"
  );
  assert.match(source.how, /SSO Start URL/u);
  assert.match(source.how, /SSO Region/u);
  assert.match(source.how, /Paste the SSO Start URL as shown/u);
  assert.match(description.site.name, /SSO Start URL from Access keys/u);
  assert.match(description.site.region, /SSO Region from IAM Identity Center/u);
});

const site = { site: "example.awsapps.com" } as const;

test("connect takes the description, and the accounts are read from the portal at the sign-in's address", async () => {
  const { run, sent } = withConnect(worker, aws, {
    account: site,
    service: description,
  });
  const listed = await run(call(listAccounts, {}));
  assert.ok(listed._tag === "Success");
  assert.deepEqual(
    listed.success.accounts.map((each) => each.account_id),
    ["123456789012"]
  );
  assert.ok(sent.every((each) => each.sign === undefined));
});

test("an access check goes to AWS's MCP server only as the signed origin, with only the declared protocol headers", async () => {
  const { run, sent } = withConnect(worker, aws, {
    account: site,
    service: description,
  });
  const checked = await run(
    call(checkAccess, { aws_account: "Sandbox", role: "ReadOnly" })
  );
  assert.ok(checked._tag === "Success");
  assert.equal(checked.success.works, true);
  const signed = sent.filter((each) => each.sign !== undefined);
  assert.deepEqual(
    signed.map((each) => each.sign?.origin),
    ["mcp", "mcp", "mcp"]
  );
  // After initialize, the session's headers ride along; connect would refuse any it was not told of.
  assert.deepEqual(signed.at(-1)?.headers, {
    "mcp-protocol-version": "2025-06-18",
    "mcp-session-id": "session-1",
  });
});

test("without send_headers in the description, connect refuses the session's headers", async () => {
  const bare = {
    ...description,
    api: { ...description.api, send_headers: [] },
  };
  const { run } = withConnect(worker, aws, { account: site, service: bare });
  // Connect refuses it before anything is sent; the worker treats that as its own fault.
  const refused = await run(
    call(checkAccess, { aws_account: "Sandbox", role: "ReadOnly" })
  );
  assert.ok(refused._tag === "Failure");
  assert.match(
    refused.failure.message,
    /was not sent: AWS does not take a header it was given: only those its api.send_headers names/u
  );
});
