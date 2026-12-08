// Alert rules and their state, firing alerts, and silences.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";
import { call } from "iii-effect";

import {
  createSilence,
  expireSilence,
  getAlertRule,
  listAlertRules,
  listAlerts,
  SilenceTooLong,
} from "../src/contracts.ts";
import { grafana, ok } from "./harness.ts";

const rules = ok({
  data: {
    groups: [
      {
        file: "Platform",
        folderUid: "f1",
        name: "api",
        rules: [
          {
            alerts: [
              { state: "Alerting" },
              { state: "Normal" },
              { state: "Alerting (NoData)" },
              { state: "Pending" },
            ],
            health: "ok",
            labels: { severity: "page" },
            lastError: "",
            name: "High latency",
            query: "histogram_quantile(0.99, …) > 1",
            state: "firing",
            type: "alerting",
            uid: "r1",
          },
          {
            health: "ok",
            name: "job:up:sum",
            query: "sum(up) by (job)",
            type: "recording",
          },
          {
            alerts: null,
            health: "nodata",
            labels: null,
            name: "Disk full",
            query: "disk_free < 0.1",
            state: "inactive",
            type: "alerting",
          },
        ],
      },
    ],
  },
  status: "success",
});

await test("alert rules come with their state, recording rules left out", async () => {
  const { run } = grafana({
    "GET /api/prometheus/grafana/api/v1/rules": rules,
  });
  const result = await run(call(listAlertRules, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.rules, [
    {
      firing: 2,
      folder: "Platform",
      group: "api",
      health: "ok",
      labels: { severity: "page" },
      name: "High latency",
      query: "histogram_quantile(0.99, …) > 1",
      state: "firing",
      uid: "r1",
    },
    {
      firing: 0,
      folder: "Platform",
      group: "api",
      health: "nodata",
      labels: {},
      name: "Disk full",
      query: "disk_free < 0.1",
      state: "inactive",
    },
  ]);
});

await test("asking for one state asks Grafana for it, and filters here for a Grafana that ignores it", async () => {
  const { run, sent } = grafana({
    "GET /api/prometheus/grafana/api/v1/rules": rules,
  });
  const result = await run(call(listAlertRules, { state: "firing" }));
  await run(call(listAlertRules, { state: "recovering" }));
  assert.deepEqual(sent[0]?.query, { limit_alerts: "0", state: "firing" });
  // Grafanas before 12 refuse recovering, so it is never sent.
  assert.deepEqual(sent[1]?.query, { limit_alerts: "0" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.rules.map(({ name }) => name),
    ["High latency"]
  );
});

await test("a rule's firing count comes from Grafana's totals when it sends them", async () => {
  const { run } = grafana({
    "GET /api/prometheus/grafana/api/v1/rules": ok({
      data: {
        groups: [
          {
            file: "Platform",
            name: "api",
            rules: [
              {
                health: "ok",
                name: "Disk full",
                query: "disk_free < 0.1",
                state: "firing",
                totals: { alerting: 3, normal: 9 },
                type: "alerting",
              },
            ],
          },
        ],
      },
      status: "success",
    }),
  });
  const result = await run(call(listAlertRules, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.rules[0]?.firing, 3);
});

await test("one rule is read in full, with the text of each query", async () => {
  const { run } = grafana({
    "GET /api/v1/provisioning/alert-rules/r1": ok({
      annotations: { summary: "p99 above 1s" },
      condition: "C",
      data: [
        {
          datasourceUid: "prom",
          model: { expr: "histogram_quantile(0.99, …)", refId: "A" },
          refId: "A",
          relativeTimeRange: { from: 600, to: 0 },
        },
        {
          datasourceUid: "__expr__",
          model: { expression: "A", refId: "C", type: "threshold" },
          refId: "C",
        },
      ],
      folderUID: "f1",
      for: "5m",
      labels: { severity: "page" },
      ruleGroup: "api",
      title: "High latency",
      uid: "r1",
    }),
  });
  const result = await run(call(getAlertRule, { uid: "r1" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    annotations: { summary: "p99 above 1s" },
    condition: "C",
    folderUid: "f1",
    for: "5m",
    group: "api",
    labels: { severity: "page" },
    paused: false,
    queries: [
      {
        datasourceUid: "prom",
        expr: "histogram_quantile(0.99, …)",
        model: { expr: "histogram_quantile(0.99, …)", refId: "A" },
        refId: "A",
      },
      {
        datasourceUid: "__expr__",
        expr: "A",
        model: { expression: "A", refId: "C", type: "threshold" },
        refId: "C",
      },
    ],
    title: "High latency",
    uid: "r1",
  });
});

const alert = (name: string, silencedBy: string[]) => ({
  annotations: {},
  endsAt: "2026-12-08T12:00:00Z",
  fingerprint: `fp-${name}`,
  generatorURL: "",
  labels: { alertname: name, severity: "page" },
  startsAt: "2026-12-08T10:00:00Z",
  status: {
    inhibitedBy: [],
    silencedBy,
    state: silencedBy.length > 0 ? "suppressed" : "active",
  },
});

await test("firing alerts are asked of Grafana's Alertmanager and matched on labels here", async () => {
  const { run, sent } = grafana({
    "GET /api/alertmanager/grafana/api/v2/alerts": ok([
      alert("High latency", []),
      alert("Disk full", ["s1"]),
    ]),
  });
  const result = await run(
    call(listAlerts, { labels: { alertname: "Disk full" } })
  );
  assert.deepEqual(sent[0]?.query, { active: "true", silenced: "true" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.alerts, [
    {
      annotations: {},
      endsAt: "2026-12-08T12:00:00Z",
      fingerprint: "fp-Disk full",
      labels: { alertname: "Disk full", severity: "page" },
      silencedBy: ["s1"],
      startsAt: "2026-12-08T10:00:00Z",
      state: "suppressed",
    },
  ]);
});

await test("a silence starts now, lasts the minutes asked, and says who made it", async () => {
  const { run, sent } = grafana({
    "POST /api/alertmanager/grafana/api/v2/silences": ok({ silenceID: "s2" }),
  });
  const result = await run(
    call(createSilence, {
      account: "ops",
      comment: "deploying",
      matchers: [
        { name: "alertname", value: "High latency" },
        { equal: false, name: "env", regex: true, value: "dev.*" },
      ],
      minutes: 90,
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.id, "s2");
  const { endsAt, startsAt, ...body } = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Unknown)
  )(sent[0]?.body);
  assert.deepEqual(body, {
    comment: "deploying",
    createdBy: "an agent",
    matchers: [
      {
        isEqual: true,
        isRegex: false,
        name: "alertname",
        value: "High latency",
      },
      { isEqual: false, isRegex: true, name: "env", value: "dev.*" },
    ],
  });
  assert.ok(typeof startsAt === "string" && typeof endsAt === "string");
  assert.equal(Date.parse(endsAt) - Date.parse(startsAt), 90 * 60_000);
  assert.equal(result.success.endsAt, endsAt);
});

await test("a silence longer than the setting allows is refused and nothing is sent", async () => {
  const { run, sent } = grafana({}, { longestSilenceHours: 1 });
  const result = await run(
    call(createSilence, {
      comment: "weekend",
      matchers: [{ name: "alertname", value: "Disk full" }],
      minutes: 61,
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SilenceTooLong
  );
  assert.deepEqual(sent, []);
});

await test("expiring a silence deletes it by id", async () => {
  const { run, sent } = grafana({
    "DELETE /api/alertmanager/grafana/api/v2/silence/s2": ok({
      message: "silence deleted",
    }),
  });
  const result = await run(call(expireSilence, { id: "s2" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { id: "s2" });
  assert.equal(sent.length, 1);
});
