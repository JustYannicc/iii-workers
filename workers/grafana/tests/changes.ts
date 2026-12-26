// Every function that asks the person first, one row each: what the person reads, every request in
// order, and a change of each field it takes. asks.test.ts and fields.test.ts go through it.
import { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { toldOtherwise } from "person-approval/testing";

import * as contracts from "../src/contracts.ts";
import {
  allowed,
  denied,
  lineOf,
  linesOf,
  linesOfAny,
  unasked,
} from "./gate.ts";
import type { Describe, Has } from "./gate.ts";
import { ok } from "./harness.ts";
import { world } from "./there.ts";

type Ran = Awaited<ReturnType<typeof denied>>;
const asJson = Schema.decodeUnknownSync(Schema.Json);

export interface Change {
  /** Where what is said of a call is not what its function does with it. */
  readonly toldOtherwise: () => Promise<readonly string[]>;
  readonly id: string;
  readonly sendsReads: boolean;
  readonly approved: () => Promise<Ran>;
  readonly denied: () => Promise<Ran>;
  readonly unasked: () => Promise<Ran>;
  /** Approved, while Grafana has something else than the person read. */
  readonly elsewhere: readonly (() => Promise<Ran>)[];
  readonly expected: {
    readonly body: unknown;
    readonly line: string;
    readonly paths: readonly string[];
  };
  readonly line: () => Promise<string>;
  /** The line of the plain call, then of each sample; `text` in place of every free text. */
  readonly samples: (
    text?: string
  ) => Promise<readonly (readonly [sample: string, line: string])[]>;
  readonly sampled: readonly string[];
  /** The lines of other inputs than the plain call, made of it; one its contract refuses has none. */
  readonly linesWith: (
    others: (
      input: typeof Schema.Json.Type
    ) => readonly (typeof Schema.Json.Type)[]
  ) => Promise<readonly string[]>;
}

const ANSWER = ok({
  id: 42,
  message: "Sent invite",
  results: { A: { frames: [] } },
  silenceID: "s2",
});
/** The texts a line may cut. */
const FREE = ["comment", "comment_now", "text"];

/** Reads answered by what Grafana has, and the change itself. */
const has =
  (there: Has): Has =>
  (sent) =>
    sent.method === "GET" ? there(sent) : ANSWER;

const change = <I extends object, O, E>(row: {
  readonly contract: FunctionSpec<I, O, E>;
  readonly describe: Describe<I>;
  readonly input: NoInfer<I>;
  readonly expected: Change["expected"];
  /** Whether it names something Grafana may call otherwise. */
  readonly names?: boolean;
  /** Whether what it sends is a GET itself, so every request is a read. */
  readonly sendsReads?: boolean;
  /** The call the samples change, where `input` gives too much to add to. */
  readonly plain?: NoInfer<I>;
  readonly fields: { readonly [K in keyof I]-?: readonly Partial<I>[] };
}): Change => {
  const { contract, describe, expected, input } = row;
  const start = row.plain ?? input;
  const samples = Object.values<readonly Partial<I>[]>(row.fields).flat();
  return {
    approved: async () => await allowed(contract, input, has(world())),
    denied: async () => await denied(contract, input, has(world())),
    elsewhere:
      row.names === true
        ? [async () => await allowed(contract, input, has(world("Payments")))]
        : [],
    expected,
    id: contract.id,
    toldOtherwise: async () =>
      await toldOtherwise({ calls: [input], contract, describe }),
    line: async () => await lineOf(describe, input),
    linesWith: async (others) =>
      await linesOfAny(describe, others(asJson(input))),
    sampled: Object.keys(row.fields),
    sendsReads: row.sendsReads === true,
    samples: async (text) => {
      const inputs = [{}, ...samples].map((sample) => {
        const call = { ...start, ...sample };
        const longer = FREE.filter((name) => Object.hasOwn(call, name));
        return text === undefined
          ? call
          : {
              ...call,
              ...Object.fromEntries(longer.map((name) => [name, text])),
            };
      });
      const lines = await linesOf(describe, inputs);
      return lines.map(
        (line, at) =>
          [
            at === 0 ? "the plain call" : JSON.stringify(samples[at - 1]),
            line,
          ] as const
      );
    },
    unasked: async () => await unasked(contract, input, has(world())),
  };
};

const account = [{ account: "home" }];
const disk = { name: "alertname", value: "Disk full" };
const PG = "GET /api/datasources/uid/pg";
const SILENCE = "/api/alertmanager/grafana/api/v2/silence";
const QUERY = "POST /api/ds/query";

export const changes: readonly Change[] = [
  change({
    contract: contracts.createSilence,
    describe: contracts.describeCreateSilence,
    expected: {
      body: undefined,
      line: 'Silence every alert whose "alertname" is "Disk full" and "env" does not match "dev.*" in Grafana for 90 minutes: NOBODY is told of them. Comment "deploying", signed as set in iii. As account "ops"',
      paths: [`POST ${SILENCE}s`],
    },
    fields: {
      account,
      comment: [{ comment: "Else" }],
      createdBy: [{ createdBy: "Ada" }],
      matchers: [
        { matchers: [{ name: "env", value: "Disk full" }] },
        { matchers: [{ name: "alertname", value: "Else" }] },
        { matchers: [{ ...disk, regex: true }] },
        { matchers: [{ ...disk, equal: false }] },
        { matchers: [{ ...disk, equal: false, regex: true }] },
        { matchers: [disk, { name: "env", value: "prod" }] },
      ],
      minutes: [{ minutes: 60 }],
    },
    input: {
      account: "ops",
      comment: "deploying",
      matchers: [
        disk,
        { equal: false, name: "env", regex: true, value: "dev.*" },
      ],
      minutes: 90,
    },
    plain: { comment: "deploying", matchers: [disk], minutes: 90 },
  }),
  change({
    contract: contracts.expireSilence,
    describe: contracts.describeExpireSilence,
    expected: {
      body: undefined,
      line: 'End the Grafana silence "Platform" (s2) now: people are told again of every alert whose "alertname" is "Disk full". As account "ops"',
      paths: [`GET ${SILENCE}/s2`, `DELETE ${SILENCE}/s2`],
    },
    fields: {
      account,
      comment_now: [{ comment_now: "Else" }],
      id: [{ id: "s3" }],
      matchers_now: [{ matchers_now: [{ name: "env", value: "prod" }] }],
    },
    input: {
      account: "ops",
      comment_now: "Platform",
      id: "s2",
      matchers_now: [disk],
    },
    names: true,
  }),
  change({
    contract: contracts.createAnnotation,
    describe: contracts.describeCreateAnnotation,
    expected: {
      body: {
        dashboardUID: "d1",
        panelId: 3,
        tags: ["deploy"],
        text: "v2.5.0",
        time: 1_796_000_000_000,
        timeEnd: 1_796_000_060_000,
      },
      line: 'Write "v2.5.0" in Grafana on the dashboard "Platform" (d1), panel "Latency" (3), at 2026-11-30T00:53:20.000Z until 2026-11-30T00:54:20.000Z, tags "deploy". Everyone who sees them reads it. As account "ops"',
      paths: ["GET /api/dashboards/uid/d1", "POST /api/annotations"],
    },
    fields: {
      account,
      dashboardTitle: [{ dashboardTitle: "Else", dashboardUid: "d1" }],
      dashboardUid: [{ dashboardTitle: "Platform", dashboardUid: "d1" }],
      panelId: [
        {
          dashboardTitle: "Platform",
          dashboardUid: "d1",
          panelId: 3,
          panelTitle: "Latency",
        },
      ],
      panelTitle: [
        {
          dashboardTitle: "Platform",
          dashboardUid: "d1",
          panelId: 3,
          panelTitle: "Errors",
        },
      ],
      tags: [{ tags: ["deploy"] }, { tags: [] }],
      text: [{ text: "Else" }],
      time: [{ time: 1000 }],
      timeEnd: [{ timeEnd: 2000 }],
    },
    input: {
      account: "ops",
      dashboardTitle: "Platform",
      dashboardUid: "d1",
      panelId: 3,
      panelTitle: "Latency",
      tags: ["deploy"],
      text: "v2.5.0",
      time: 1_796_000_000_000,
      timeEnd: 1_796_000_060_000,
    },
    names: true,
    plain: { text: "v2.5.0" },
  }),
  change({
    contract: contracts.runQuery,
    describe: contracts.describeRunQuery,
    expected: {
      body: {
        from: "now-1h",
        queries: [
          {
            datasource: { uid: "pg" },
            format: "table",
            maxDataPoints: 2,
            rawSql: "delete from jobs",
            refId: "A",
          },
        ],
        to: "now-5m",
      },
      line: 'Query Grafana\'s "Platform" (pg), now-1h to now-5m if used: {"format":"table","rawSql":"delete from jobs"}. Runs with the data source\'s own rights: may change data. Holds DELETE. As account "ops"',
      paths: [PG, QUERY],
    },
    fields: {
      account,
      datasource: [{ datasource: "my" }],
      datasourceName: [{ datasourceName: "Else" }],
      frames: [{ frames: 5 }],
      from: [{ from: "now-2h" }],
      maxDataPoints: [{ maxDataPoints: 5 }],
      model: [{ model: { rawSql: "select 2" } }],
      rows: [{ rows: 5 }],
      to: [{ to: "now-1m" }],
    },
    input: {
      account: "ops",
      datasource: "pg",
      datasourceName: "Platform",
      model: { format: "table", rawSql: "delete from jobs" },
      to: "now-5m",
    },
    names: true,
  }),
  change({
    contract: contracts.createInvite,
    describe: contracts.describeCreateInvite,
    expected: {
      body: {
        loginOrEmail: "ada@example.com",
        name: "Ada",
        role: "Editor",
        sendEmail: true,
      },
      line: 'Invite "ada@example.com" ("Ada") to the whole Grafana organisation as Editor, who can change its dashboards and alerts. Grafana mails them, or adds them at once. As account "ops"',
      paths: ["POST /api/org/invites"],
    },
    fields: {
      account,
      email: [{ email: "bo@example.com" }],
      name: [{ name: "Bo" }],
      role: [{ role: "Admin" }, { role: "None" }, { role: "Viewer" }],
    },
    input: {
      account: "ops",
      email: "ada@example.com",
      name: "Ada",
      role: "Editor",
    },
  }),
  change({
    contract: contracts.revokeInvite,
    describe: contracts.describeRevokeInvite,
    expected: {
      body: undefined,
      line: 'Withdraw every open invitation of "ada@example.com" to the whole Grafana organisation: its links let nobody join any more. Grafana does not tell them. As account "ops"',
      paths: ["GET /api/org/invites", "PATCH /api/org/invites/c1/revoke"],
    },
    fields: { account, email: [{ email: "bo@example.com" }] },
    input: { account: "ops", email: "ada@example.com" },
  }),
  change({
    contract: contracts.apiGetThrough,
    describe: contracts.describeApiGetThrough,
    expected: {
      body: undefined,
      line: 'Fetch "resources/api/v1/labels?limit=5" through Grafana\'s "Platform" (pg). It only reads. As account "ops"',
      paths: [
        PG,
        "GET /api/datasources/uid/pg/resources/api/v1/labels?limit=5",
      ],
    },
    fields: {
      account,
      datasourceName: [{ datasourceName: "Else" }],
      path: [{ path: "/api/datasources/uid/pg/resources/api/v1/series" }],
      query: [{ query: { limit: "6" } }, { query: { most: "5" } }],
    },
    input: {
      account: "ops",
      datasourceName: "Platform",
      path: "/api/datasources/uid/pg/resources/api/v1/labels",
      query: { limit: "5" },
    },
    names: true,
    sendsReads: true,
  }),
  change({
    contract: contracts.apiSend,
    describe: contracts.describeApiSend,
    expected: {
      body: { parentUid: "f2" },
      line: 'Grafana: Move the folder "Platform" (f1) from "Above" into the folder "Platform" (f2). Who can see and change all in it changes with that, and policies or silences that match its place may not match its alerts. As account "ops"',
      paths: [
        "GET /api/folders/f1",
        "GET /api/folders/f2",
        "POST /api/folders/f1/move",
      ],
    },
    fields: {
      account,
      fields: [
        { fields: { title: "Else" } },
        { fields: { description: "New", title: "Runbooks" } },
      ],
      method: [
        {
          fields: {},
          method: "DELETE",
          now: { dashboard: "Platform" },
          path: "/api/dashboards/uid/d1",
        },
      ],
      now: [{ now: { folder: "Else" } }],
      path: [{ path: "/api/folders/f3" }],
    },
    input: {
      account: "ops",
      fields: { parentUid: "f2" },
      method: "POST",
      now: {
        folder: "Platform",
        "new parent": "Platform",
        "old parent": "Above",
      },
      path: "/api/folders/f1/move",
    },
    names: true,
    plain: {
      fields: { title: "Runbooks" },
      method: "PUT",
      now: { folder: "Platform" },
      path: "/api/folders/f1",
    },
  }),
];
