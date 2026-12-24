// The account and role picker: listing from the portal, production marks, the default.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { checkAccounts } from "../src/check-contract.ts";
import { SCOPE } from "../src/choices.ts";
import {
  ChooseTarget,
  ConnectNotReady,
  getTasks,
  listAccounts,
  refreshAccounts,
  setDefault,
  setProduction,
  SignInRequired,
} from "../src/contracts.ts";
import { standIn, WORK_ID } from "./stand-in.ts";

test("the first listing reads every page of accounts and each account's roles; the next reads nothing", async () => {
  const { run, sent } = standIn({ pageSize: 1 });
  const first = await run(call(listAccounts, {}));
  assert.ok(first._tag === "Success");
  assert.deepEqual(
    first.success.accounts.map((each) => [
      each.account_id,
      each.roles,
      each.production,
    ]),
    [
      ["123456789012", ["ReadOnly", "Admin"], false],
      ["111122223333", ["ReadOnly"], true],
    ]
  );
  assert.equal(first.success.sign_in, "work");
  assert.equal(first.success.default, null);
  // Two pages of accounts, then the roles of each; nothing signed, nothing sent to the MCP server.
  assert.deepEqual(
    sent.map((each) => [
      each.path,
      each.query?.next_token,
      each.query?.account_id,
    ]),
    [
      ["/assignment/accounts", undefined, undefined],
      ["/assignment/accounts", "1", undefined],
      ["/assignment/roles", undefined, "123456789012"],
      ["/assignment/roles", undefined, "111122223333"],
    ]
  );
  assert.ok(sent.every((each) => each.sign === undefined));
  // The account's root email from the portal is not passed on.
  assert.ok(!JSON.stringify(first.success).includes("root@example.com"));
  const before = sent.length;
  const second = await run(call(listAccounts, {}));
  assert.ok(second._tag === "Success");
  assert.equal(sent.length, before);
});

test("a production mark follows the account id through a rename and a refresh", async () => {
  const { fake, run } = standIn();
  const marked = await run(
    call(setProduction, { aws_account_id: "123456789012", production: true })
  );
  assert.ok(marked._tag === "Success");
  const unmarked = await run(
    call(setProduction, { aws_account_id: "111122223333", production: false })
  );
  assert.ok(unmarked._tag === "Success");
  fake.accounts = [
    { id: "123456789012", name: "Sandbox renamed", roles: ["ReadOnly"] },
    { id: "111122223333", name: "shop-prod", roles: ["ReadOnly"] },
  ];
  const after = await run(call(refreshAccounts, {}));
  assert.ok(after._tag === "Success");
  assert.deepEqual(
    after.success.accounts.map((each) => [each.account_name, each.production]),
    [
      ["Sandbox renamed", true],
      ["shop-prod", false],
    ]
  );
});

test("marking an account that is not assigned is refused", async () => {
  const { run } = standIn();
  const result = await run(
    call(setProduction, { aws_account_id: "555555555555", production: true })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ChooseTarget
  );
});

test("a default is saved by name or id, needs both parts, and clears", async () => {
  const { run } = standIn();
  const half = await run(call(setDefault, { aws_account: "Sandbox" }));
  assert.ok(half._tag === "Failure" && half.failure instanceof ChooseTarget);
  const saved = await run(
    call(setDefault, { aws_account: "sandbox", role: "Admin" })
  );
  assert.ok(saved._tag === "Success");
  assert.deepEqual(saved.success.default, {
    account_id: "123456789012",
    role: "Admin",
  });
  const wrongRole = await run(
    call(setDefault, { aws_account: "shop-prod", role: "Admin" })
  );
  assert.ok(
    wrongRole._tag === "Failure" && wrongRole.failure instanceof ChooseTarget
  );
  const cleared = await run(call(setDefault, {}));
  assert.ok(cleared._tag === "Success");
  assert.equal(cleared.success.default, null);
});

test("a connect without an AWS sign-in: a listing says so and nothing else happens", async () => {
  const { run } = standIn({ unknown: true });
  const result = await run(call(listAccounts, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ConnectNotReady
  );
  assert.match(result.failure.message, /has no IAM Identity Center sign-in/u);
});

test("a new sign-in under an old name starts over: its accounts read anew, old marks and default dropped", async () => {
  const { fake, raised, run } = standIn();
  await run(
    call(setProduction, { aws_account_id: "123456789012", production: true })
  );
  await run(call(setDefault, { aws_account: "Sandbox", role: "Admin" }));
  fake.signIns = [
    {
      connectedAt: "2026-02-01T00:00:00.000Z",
      id: "7d9e2f34-1111-4222-8333-944455556666",
      name: "work",
    },
  ];
  fake.accounts = [{ id: "777788889999", name: "Other", roles: ["ReadOnly"] }];
  const after = await run(call(listAccounts, {}));
  assert.ok(after._tag === "Success");
  assert.deepEqual(
    after.success.accounts.map((each) => [each.account_id, each.production]),
    [["777788889999", false]]
  );
  assert.equal(after.success.default, null);
  assert.deepEqual(raised, []);
});

test("a refresh that finds accounts or roles assigned or taken away raises aws::on-accounts-changed", async () => {
  const { fake, raised, run } = standIn();
  await run(call(listAccounts, {}));
  assert.deepEqual(raised, []);
  fake.accounts = [
    { id: "123456789012", name: "Sandbox", roles: ["ReadOnly", "Billing"] },
    { id: "444455556666", name: "New", roles: ["ReadOnly"] },
  ];
  await run(call(refreshAccounts, {}));
  assert.deepEqual(raised, [
    {
      accounts_added: ["444455556666"],
      accounts_removed: ["111122223333"],
      roles: [
        { account_id: "123456789012", added: ["Billing"], removed: ["Admin"] },
      ],
      sign_in: "work",
    },
  ]);
  await run(call(refreshAccounts, {}));
  assert.equal(raised.length, 1);
});

test("the scheduled check reads again only sign-ins not read for check_every_hours", async () => {
  const { fake, raised, run, state } = standIn();
  await run(call(listAccounts, {}));
  fake.accounts = [
    { id: "123456789012", name: "Sandbox", roles: ["ReadOnly"] },
  ];
  await run(call(checkAccounts, {}));
  assert.equal(raised.length, 0);
  // Read seven hours ago, as the state worker would hold it.
  const kept = Schema.decodeUnknownSync(
    Schema.Struct({ value: Schema.String })
  )(state("state::get", { key: `account/${WORK_ID}`, scope: SCOPE }));
  const saved = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Unknown)
  )(JSON.parse(kept.value));
  state("state::set", {
    key: `account/${WORK_ID}`,
    scope: SCOPE,
    value: JSON.stringify({
      ...saved,
      refreshed_at: new Date(Date.now() - 7 * 3_600_000).toISOString(),
    }),
  });
  await run(call(checkAccounts, {}));
  assert.equal(raised.length, 1);
});

test("a role a call finds taken away or added is corrected and raises aws::on-accounts-changed", async () => {
  const { fake, raised, run } = standIn();
  await run(call(listAccounts, {}));
  fake.accounts = [
    { id: "123456789012", name: "Sandbox", roles: ["ReadOnly", "Billing"] },
    { id: "111122223333", name: "shop-prod", roles: ["ReadOnly"] },
  ];
  const result = await run(
    call(getTasks, { arguments: {}, aws_account: "Sandbox", role: "Admin" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ChooseTarget
  );
  assert.deepEqual(raised, [
    {
      accounts_added: [],
      accounts_removed: [],
      roles: [
        { account_id: "123456789012", added: ["Billing"], removed: ["Admin"] },
      ],
      sign_in: "work",
    },
  ]);
  await run(call(refreshAccounts, {}));
  assert.equal(raised.length, 1);
});

test("a change that could not be raised is kept and raised by the next save", async () => {
  const { fake, raised, run } = standIn();
  await run(call(listAccounts, {}));
  fake.accounts = [
    { id: "123456789012", name: "Sandbox", roles: ["ReadOnly", "Admin"] },
  ];
  fake.raiseFails = 1;
  await run(call(refreshAccounts, {}));
  assert.equal(raised.length, 0);
  await run(call(refreshAccounts, {}));
  assert.deepEqual(raised, [
    {
      accounts_added: [],
      accounts_removed: ["111122223333"],
      roles: [],
      sign_in: "work",
    },
  ]);
  await run(call(refreshAccounts, {}));
  assert.equal(raised.length, 1);
});

test("a sign-in connect needs again says so, with credentials in its reason withheld", async () => {
  const { run } = standIn({
    signInAgain:
      "the portal answered 401 for aws_session_token=IQoJb3JpZ2luX2VjEXAMPLETOKENVALUE",
  });
  const result = await run(call(listAccounts, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.equal(
    result.failure.sign_in_url,
    "http://127.0.0.1:3111/connect/start?service=aws"
  );
  assert.doesNotMatch(result.failure.reason, /EXAMPLETOKENVALUE/u);
  assert.match(result.failure.reason, /\[withheld\]/u);
});

test("a cached listing respects the current sign-in status and recovers after renewal elsewhere", async () => {
  const { fake, run } = standIn();
  const list = call(listAccounts, { account: "work" });
  const before = await run(list);
  assert.equal(before._tag, "Success");
  fake.needsSignIn = true;
  const expired = await run(list);
  assert.ok(
    expired._tag === "Failure" && expired.failure instanceof SignInRequired
  );
  fake.needsSignIn = false;
  const after = await run(list);
  assert.equal(after._tag, "Success");
});
