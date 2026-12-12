// Reads through AWS's managed MCP server: the target each runs as and what it sends; and what the
// worker refuses for an agent, sending nothing.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { call } from "iii-effect";
import { payloadsOffTraces } from "iii-effect/private";

import {
  applicationsList,
  ChooseTarget,
  ConnectNotReady,
  accountClose,
  billingAccess,
  consoleOpen,
  credentialsGet,
  download,
  getTasks,
  mfaRegister,
  NotOffered,
  NotPossible,
  paymentMethodsChange,
  rootManage,
  supportPlan,
  setDefault,
  signIn,
  upload,
} from "../src/contracts.ts";
import { rpc, standIn } from "./stand-in.ts";

const toMcp = (sent: ReturnType<typeof standIn>["sent"]) =>
  sent.filter((each) => each.sign !== undefined);

await test("aws___get_tasks opens a session and calls the tool, every request signed as the chosen role", async () => {
  const { run, sent } = standIn({ stream: true });
  const result = await run(
    call(getTasks, {
      arguments: { task: "list buckets" },
      aws_account: "Sandbox",
      role: "ReadOnly",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.text, ["tasks"]);
  assert.deepEqual(result.success.ran, {
    account_id: "123456789012",
    account_name: "Sandbox",
    production: false,
    role: "ReadOnly",
    sign_in: "work",
  });
  const mcp = toMcp(sent);
  assert.deepEqual(
    mcp.map((each) => rpc(each).method),
    ["initialize", "notifications/initialized", "tools/call"]
  );
  for (const each of mcp) {
    assert.deepEqual(each.sign, {
      account_id: "123456789012",
      origin: "mcp",
      role: "ReadOnly",
      wait_seconds: 60,
    });
    assert.equal(each.path, "/mcp");
    assert.equal(each.method, "POST");
  }
  const toolCall = mcp.at(2);
  assert.ok(toolCall !== undefined);
  assert.equal(toolCall.headers?.["mcp-session-id"], "session-7");
  assert.equal(toolCall.headers?.["mcp-protocol-version"], "2025-06-18");
  assert.deepEqual(rpc(toolCall).params, {
    arguments: { task: "list buckets" },
    name: "aws___get_tasks",
  });
  // The role was asked about again right before the call.
  const lastRoles = sent.findLast((each) => each.path === "/assignment/roles");
  assert.equal(lastRoles?.query?.account_id, "123456789012");
});

await test("without an account, only a saved default fills it; without one nothing is sent", async () => {
  const { run, sent } = standIn();
  const none = await run(call(getTasks, { arguments: {} }));
  assert.ok(none._tag === "Failure" && none.failure instanceof ChooseTarget);
  assert.equal(toMcp(sent).length, 0);
  await run(call(setDefault, { aws_account: "123456789012", role: "Admin" }));
  const filled = await run(call(getTasks, { arguments: {} }));
  assert.ok(filled._tag === "Success");
  assert.equal(filled.success.ran.role, "Admin");
});

await test("an account with one role needs no role named; one with two does", async () => {
  const { run } = standIn();
  const one = await run(
    call(getTasks, { arguments: {}, aws_account: "shop-prod" })
  );
  assert.ok(one._tag === "Success");
  assert.equal(one.success.ran.role, "ReadOnly");
  const two = await run(
    call(getTasks, { arguments: {}, aws_account: "Sandbox" })
  );
  assert.ok(two._tag === "Failure" && two.failure instanceof ChooseTarget);
});

await test("what the portal does that an agent may not say why, and send nothing", async () => {
  const { run, sent } = standIn();
  const target = { aws_account: "Sandbox", role: "Admin" };
  const opened = await run(call(consoleOpen, target));
  assert.ok(opened._tag === "Failure" && opened.failure instanceof NotPossible);
  const keys = await run(call(credentialsGet, target));
  assert.ok(keys._tag === "Failure" && keys.failure instanceof NotPossible);
  const mfa = await run(call(mfaRegister, {}));
  assert.ok(mfa._tag === "Failure" && mfa.failure instanceof NotPossible);
  const apps = await run(call(applicationsList, {}));
  assert.ok(apps._tag === "Failure" && apps.failure instanceof NotOffered);
  const object = { ...target, bucket: "b", key: "k", storage_key: "k" };
  const put = await run(call(upload, object));
  assert.ok(put._tag === "Failure" && put.failure instanceof NotOffered);
  const got = await run(call(download, object));
  assert.ok(got._tag === "Failure" && got.failure instanceof NotOffered);
  const oauth = await run(call(signIn, { method: "oauth" }));
  assert.ok(oauth._tag === "Failure" && oauth.failure instanceof NotPossible);
  // What only the root user or the console does.
  const inAccount = { aws_account: "Sandbox" };
  for (const refused of [
    await run(call(rootManage, inAccount)),
    await run(call(accountClose, inAccount)),
    await run(call(billingAccess, inAccount)),
    await run(call(paymentMethodsChange, inAccount)),
    await run(call(supportPlan, inAccount)),
  ]) {
    assert.ok(
      refused._tag === "Failure" && refused.failure instanceof NotPossible
    );
  }
  assert.equal(sent.length, 0);
});

await test("signing in asks connect for the link; a connect that does not know AWS says so", async () => {
  const { run } = standIn({ unknown: true });
  const result = await run(call(signIn, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ConnectNotReady
  );
});

await test("the worker keeps function payloads out of traces", async () => {
  assert.equal(payloadsOffTraces(), true);
  const entry = await readFile(
    new URL("../src/index.ts", import.meta.url),
    "utf-8"
  );
  assert.equal(
    entry.indexOf('import "iii-effect/private";'),
    entry.indexOf("import "),
    "src/index.ts imports iii-effect/private before anything else"
  );
});
