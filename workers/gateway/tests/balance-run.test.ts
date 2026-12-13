import assert from "node:assert/strict";

import { call, memoryState } from "iii-effect";
import { test } from "vitest";

import type { AccountShare } from "../src/balance-contract.ts";
import { balanceExplain, balanceRun } from "../src/contracts.ts";
import { list, noFileName } from "./balance-fixtures.ts";
import { emailCallers, harness } from "./harness.ts";

test("balance explanations give email only to the app caller", async () => {
  await Promise.all(
    emailCallers.map(async ({ caller, seesEmail }) => {
      const { run } = harness(
        { "auth-files": { body: list([3]) } },
        { caller, state: memoryState() }
      );
      const balanced = await run(call(balanceRun, { trigger: ["turn"] }));
      assert.ok(balanced._tag === "Success");
      const result = await run(call(balanceExplain, {}));
      assert.ok(result._tag === "Success");
      const account = result.success.vendors[0]?.accounts[0];
      assert.ok(account);
      assert.equal(account.label, "claude-aaaaaa");
      assert.equal("email" in account, seesEmail);
      if (seesEmail) {
        assert.equal(account.email, "aaaaaa1111111111@example.com");
      } else {
        noFileName(JSON.stringify(result.success));
      }
    })
  );
});

test("watching works the shares out and keeps them, and writes nothing", async () => {
  const state = memoryState();
  const { eventsOf, run, seen } = harness(
    { "auth-files": { body: list([3]) } },
    { state }
  );
  const result = await run(call(balanceRun, { trigger: ["turn"] }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.vendors, [{ kind: "claude", mode: "watch" }]);
  assert.deepEqual(
    seen.map(({ method, url }) => [method, url.pathname]),
    [["GET", "/v0/management/auth-files"]]
  );
  const explained = await run(call(balanceExplain, {}));
  assert.ok(explained._tag === "Success");
  const [vendor] = explained.success.vendors;
  assert.equal(vendor?.mode, "watch");
  assert.deepEqual(vendor?.trigger, ["turn"]);
  assert.deepEqual(
    vendor?.accounts.map((account) => [
      account.label,
      account.weight,
      account.reason,
    ]),
    [
      ["claude-aaaaaa", 86, "reading"],
      ["claude-bbbbbb", 14, "reading"],
    ]
  );
  assert.deepEqual(
    vendor?.accounts.map(({ proxyWeight }) => proxyWeight),
    [3, undefined]
  );
  assert.equal(result.success.nextAt, vendor?.accounts[0]?.resetsAt);
  assert.deepEqual(
    vendor?.accounts.map(({ email }) => email),
    ["aaaaaa1111111111@example.com", "bbbbbb2222222222@example.com"]
  );
  noFileName(
    JSON.stringify(
      explained.success.vendors.map((each) => ({
        ...each,
        accounts: each.accounts.map(({ email: _email, ...account }) => account),
      }))
    )
  );
  noFileName(JSON.stringify(await eventsOf("gateway::balance::explain")));
  noFileName(JSON.stringify(await eventsOf("gateway::balance::run")));
});

const share = (
  index: string,
  weight: number,
  reason: AccountShare["reason"] = "reading"
): AccountShare => ({
  index,
  label: "rule-label@example.com",
  reason,
  share: weight / 100,
  usable: weight !== 0,
  weight,
  why: "Fixture rule",
});

const firstIndex = "aaaaaa1111111111";
const secondIndex = "bbbbbb2222222222";
const tick = () => call(balanceRun, { trigger: ["manual"] });

test("a replacement rule's proposed weight uses the gateway account label in the wide event", async () => {
  const stub = harness(
    { "auth-files": { body: list([3]) } },
    {
      balance: { rule: "fixture::shares" },
      state: memoryState(),
      ruleVendors: [
        {
          kind: "claude",
          accounts: [share(firstIndex, 60), share(secondIndex, 40)],
          even: false,
        },
      ],
    }
  );
  const result = await stub.run(tick());
  assert.equal(result._tag, "Success");
  const events = await stub.eventsOf(balanceRun.id);
  assert.match(JSON.stringify(events), /"claude-aaaaaa":"60 reading"/u);
  noFileName(JSON.stringify(events));
  const explained = await stub.run(call(balanceExplain, {}));
  assert.ok(explained._tag === "Success");
  assert.equal(
    explained.success.vendors[0]?.accounts[0]?.label,
    "claude-aaaaaa"
  );
});

test("watch rejects replacement weights outside the range, below the floor or for another vendor", async () => {
  const files = list().files.map((entry) =>
    entry.auth_index === secondIndex ? { ...entry, provider: "codex" } : entry
  );
  const invalid = async (account: AccountShare, issue: RegExp) => {
    const stub = harness(
      { "auth-files": { body: { files } } },
      {
        balance: { rule: "fixture::shares" },
        state: memoryState(),
        ruleVendors: [{ kind: "claude", accounts: [account], even: false }],
      }
    );
    const result = await stub.run(tick());
    assert.ok(result._tag === "Success");
    assert.match(result.success.issue ?? "", issue);
    const explained = await stub.run(call(balanceExplain, {}));
    assert.ok(explained._tag === "Success");
    assert.equal(explained.success.issue, result.success.issue);
    assert.deepEqual(explained.success.vendors, []);
  };
  await invalid(share(secondIndex, 50), /outside its vendor/u);
  await invalid(share(firstIndex, 0), /below the account's minimum/u);
  await invalid(
    share(firstIndex, 0, "reserve"),
    /below the account's minimum/u
  );
  await invalid(
    share(firstIndex, 0, "skipped"),
    /below the account's minimum/u
  );
  await invalid(share(firstIndex, 101), /integer weights from 0 to 100/u);
  await invalid(share(firstIndex, -1), /integer weights from 0 to 100/u);
});

test("off skips the rule for a vendor", async () => {
  const stub = harness(
    { "auth-files": { body: list() } },
    {
      balance: { mode: { claude: "off" }, rule: "fixture::missing" },
      state: memoryState(),
    }
  );
  const result = await stub.run(tick());
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.vendors, [{ kind: "claude", mode: "off" }]);
  assert.equal(result.success.nextAt, undefined);
  const explained = await stub.run(call(balanceExplain, {}));
  assert.ok(explained._tag === "Success");
  assert.deepEqual(explained.success.vendors[0]?.accounts, []);
});

test("an eligible vendor must have a full share even when the rule marks every account unusable", async () => {
  const stub = harness(
    { "auth-files": { body: list() } },
    {
      balance: { rule: "fixture::shares" },
      ruleVendors: [
        {
          kind: "claude",
          accounts: [firstIndex, secondIndex].map((index) => ({
            ...share(index, 0),
            weight: 1,
          })),
          even: false,
        },
      ],
    }
  );
  const result = await stub.run(tick());
  assert.ok(result._tag === "Success");
  assert.match(result.success.issue ?? "", /add up to 1/u);
  assert.deepEqual(result.success.vendors, []);
});

test("a disabled account must have zero share even when the rule marks it usable", async () => {
  const files = list().files.map((entry) => ({ ...entry, disabled: true }));
  const stub = harness(
    { "auth-files": { body: { files } } },
    {
      balance: { rule: "fixture::shares" },
      ruleVendors: [
        {
          kind: "claude",
          accounts: [
            share(firstIndex, 100),
            { ...share(secondIndex, 0), weight: 1 },
          ],
          even: false,
        },
      ],
    }
  );
  const result = await stub.run(tick());
  assert.ok(result._tag === "Success");
  assert.match(
    result.success.issue ?? "",
    /zero for accounts that cannot serve/u
  );
  assert.deepEqual(result.success.vendors, []);
});

test("watch rejects a whole rule result with missing accounts or invalid shares", async () => {
  const cases = [
    { accounts: [share(firstIndex, 100)], issue: /every account/u },
    { accounts: [], issue: /every account/u },
    {
      accounts: [
        { ...share(firstIndex, 40), share: 2 },
        share(secondIndex, 60),
      ],
      issue: /shares from 0 to 1/u,
    },
    {
      accounts: [
        { ...share(firstIndex, 40), share: -0.1 },
        share(secondIndex, 60),
      ],
      issue: /shares from 0 to 1/u,
    },
    {
      accounts: [share(firstIndex, 60), share(secondIndex, 60)],
      issue: /add up to 1/u,
    },
  ];
  await Promise.all(
    cases.map(async ({ accounts, issue }) => {
      const stub = harness(
        { "auth-files": { body: list() } },
        {
          balance: { rule: "fixture::shares" },
          ruleVendors: [{ kind: "claude", accounts, even: false }],
          state: memoryState(),
        }
      );
      const result = await stub.run(tick());
      assert.ok(result._tag === "Success");
      assert.match(result.success.issue ?? "", issue);
      const explained = await stub.run(call(balanceExplain, {}));
      assert.ok(explained._tag === "Success");
      assert.deepEqual(explained.success.vendors, []);
    })
  );
});
