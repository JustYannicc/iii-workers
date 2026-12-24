// The functions that ask: nothing is sent without the person's approval of exactly that call,
// nothing is changed when Grafana has something else than they read, and what goes out once both
// hold.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { allowed, lineOf, lineOfUntyped, unasked, untyped } from "./gate.ts";
import { ok } from "./harness.ts";
import { world } from "./there.ts";

for (const one of changes) {
  test(`${one.id} sends nothing the person said no to, or that no session asked`, async () => {
    const denied = await one.denied();
    assert.deepEqual([denied.failure, denied.paths], ["not_allowed", []]);
    const outside = await one.unasked();
    assert.deepEqual(
      [outside.failure, outside.paths],
      ["not_through_harness", []]
    );
  });

  test(`${one.id} does exactly what was approved`, async () => {
    const ran = await one.approved();
    assert.equal(ran.failure, undefined, ran.said);
    assert.deepEqual(ran.paths, one.expected.paths);
    assert.ok(ran.stays);
    assert.equal(ran.changes.length, one.sendsReads ? 0 : 1);
    // A silence's times are now: alerts.test.ts reads its body.
    if (one.id !== contracts.createSilence.id) {
      assert.deepEqual(ran.changes[0]?.body, one.expected.body);
    }
  });

  test(`${one.id} tells the person approving it what it does`, async () => {
    assert.equal(await one.line(), one.expected.line);
  });

  for (const elsewhere of one.elsewhere) {
    test(`${one.id} changes nothing when Grafana has it otherwise`, async () => {
      const ran = await elsewhere();
      assert.deepEqual(ran.changes, []);
      assert.equal(ran.failure, "reads_otherwise");
      assert.ok(ran.paths.length < one.expected.paths.length);
      // What Grafana has instead is not said: a failure ends up in traces.
      assert.doesNotMatch(ran.said, /Payments/u);
    });
  }
}

const silence = async (
  ...matchers: typeof contracts.createSilence.input.Type.matchers
) =>
  await lineOf(contracts.describeCreateSilence, {
    comment: "x",
    matchers,
    minutes: 5,
  });

test("a silence that leaves nearly no alert out says ALL ALERTS, one that asks for a value does not", async () => {
  const wide = await Promise.all([
    silence({ name: "alertname", regex: true, value: ".*" }),
    silence({ name: "alertname", regex: true, value: ".+" }),
    silence({ name: "alertname", regex: true, value: "(?:a|.)*" }),
    silence({ name: "alertname", regex: true, value: "[^x]+" }),
    silence({ equal: false, name: "alertname", value: "Disk full" }),
    silence({ equal: false, name: "team", value: "" }),
    silence({ name: "nobody_has_this", value: "" }),
    silence({ name: "nobody_has_this", regex: true, value: "x?" }),
    silence({ name: "alertname", regex: true, value: String.raw`\w.*` }),
    silence({ name: "alertname", regex: true, value: "[A-Za-z].*" }),
    silence({ name: "alertname", regex: true, value: "[^~]+" }),
    silence({ name: "alertname", regex: true, value: ".*e.*" }),
    silence({ name: "alertname", regex: true, value: "[a-m].*|[n-z].*" }),
    // Every name written the way Prometheus rules are, such as KubePodCrashLooping.
    silence({ name: "alertname", regex: true, value: "[A-Z][A-Za-z]+" }),
  ]);
  for (const line of wide) {
    assert.match(line, /^Silence ALL ALERTS whose /u);
  }
  const narrow = await Promise.all([
    silence({ name: "alertname", value: "Disk full" }),
    silence({ name: "alertname", regex: true, value: "Disk.*" }),
    silence({ name: "env", regex: true, value: "prod|staging" }),
    silence({ name: "alertname", regex: true, value: ".*[Dd]isk.*" }),
    silence(
      { name: "alertname", regex: true, value: ".*" },
      { name: "env", value: "dev" }
    ),
  ]);
  for (const line of narrow) {
    assert.match(line, /^Silence every alert whose /u);
  }
  const unread = await silence({ name: "a", regex: true, value: "(?i)disk" });
  assert.match(unread, /^This will be refused: a matcher's value/u);
});

test("ending a silence hands back what it was, and other matchers stop it", async () => {
  const input = {
    comment_now: "Platform",
    id: "s2",
    matchers_now: [{ name: "alertname", value: "Disk full" }],
  };
  const ended = await allowed(contracts.expireSilence, input, (sent) =>
    sent.method === "GET" ? world()(sent) : ok({ message: "silence deleted" })
  );
  assert.deepEqual(ended.answer, {
    before: {
      comment: "Platform",
      endsAt: "2026-12-08T12:00:00Z",
      matchers: [
        { equal: true, name: "alertname", regex: false, value: "Disk full" },
      ],
    },
    id: "s2",
  });
  const other = await allowed(
    contracts.expireSilence,
    { ...input, matchers_now: [{ name: "alertname", value: "Disk" }] },
    world()
  );
  assert.deepEqual([other.failure, other.changes], ["reads_otherwise", []]);
});

test("a panel that is not on the dashboard stops the annotation", async () => {
  const ran = await allowed(
    contracts.createAnnotation,
    {
      dashboardTitle: "Platform",
      dashboardUid: "d1",
      panelId: 9,
      panelTitle: "Latency",
      text: "v2",
    },
    world()
  );
  assert.deepEqual([ran.failure, ran.changes], ["not_found", []]);
});

test("a field the function does not take is refused by its name, and the person is told so", async () => {
  const input = {
    email: "ada@example.com",
    role: "Viewer",
    sendEmail: "false",
  };
  const refused = await unasked(
    untyped(contracts.createInvite),
    input,
    world()
  );
  assert.match(refused.said, /it takes no field sendEmail/u);
  assert.deepEqual(refused.paths, []);
  const line = await lineOfUntyped(contracts.describeCreateInvite, input);
  assert.match(line, /^This will be refused: it takes no field sendEmail/u);
});

test("each function that would act and cannot says so in its contract, and asks nobody", () => {
  const Refuses = Schema.Struct({
    id: Schema.String,
    onBehalf: Schema.String,
    refuses: Schema.String,
  });
  assert.deepEqual(
    Object.values(contracts)
      .filter(Schema.is(Refuses))
      .map(({ id, onBehalf }) => `${id} ${onBehalf}`)
      .toSorted(),
    [
      "grafana::assistant::ask spends",
      "grafana::contact-points::secrets::keep nobody_else",
      "grafana::invites::revoke sends",
      "grafana::plugins::install administers",
      "grafana::service-accounts::tokens::create sends",
    ]
  );
});
