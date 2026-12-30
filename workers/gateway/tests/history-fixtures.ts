import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import fsPath from "node:path";

import { Schema } from "effect";
import type { Mutable } from "effect/Types";
import type { MemoryState } from "iii-effect";
import type { TestContext } from "vitest";

import type { settings } from "../src/settings.ts";
import { historyDefaults } from "../src/usage/history-settings.ts";
import type { ManagerRow } from "../src/usage/manager-event.ts";
import { accountList, claudeActive, FIXTURE_NOW } from "./fixtures.ts";
import { harness, instance, KEY } from "./harness.ts";

export const managerUrl = "https://history.example.com";
export const pricesUrl = "https://prices.example.com/api.json";
export const managerRef = "secret://TEST_HISTORY_KEY";
export const historyKey = "fixture-history-key";
export const account = claudeActive.auth_index;
export const model = "fixture-model";
export const lab = "claude";

type Row = typeof ManagerRow.Type &
  Required<
    Pick<
      typeof ManagerRow.Type,
      | "request_id"
      | "event_hash"
      | "auth_index"
      | "auth_provider_snapshot"
      | "account_snapshot"
    >
  > & { readonly id: number };

interface HistoryControl {
  fail: number | undefined;
  failOn: number;
  failCountFrom: number | undefined;
  key: string;
}

export const event = (id: number, at: number): Row => ({
  id,
  event_hash: `hash-${id}`,
  request_id: `request-${id}`,
  timestamp_ms: at,
  auth_index: account,
  auth_provider_snapshot: lab,
  account_snapshot: "active@example.com",
  model,
  input_tokens: 100,
  output_tokens: 20,
  cached_tokens: 0,
  cache_read_tokens: 10,
  cache_creation_tokens: 0,
  reasoning_tokens: 4,
  total_tokens: 120,
  failed: false,
  fail_status_code: null,
});
const AnalyticsQuery = Schema.Struct({
  from_ms: Schema.Int,
  to_ms: Schema.Int,
  filters: Schema.Struct({ include_failed: Schema.Boolean }),
  include: Schema.Struct({
    events_page: Schema.Struct({
      limit: Schema.Int,
      before_ms: Schema.optionalKey(Schema.Int),
      before_id: Schema.optionalKey(Schema.Int),
    }),
  }),
});
export type Query = typeof AnalyticsQuery.Type;
const decode = Schema.decodeUnknownSync(AnalyticsQuery);
const decodePreview = Schema.decodeUnknownOption(
  Schema.Struct({
    include: Schema.Struct({
      drilldown_preview: Schema.Struct({
        from_ms: Schema.Int,
        to_ms: Schema.Int,
        limit: Schema.Literal(1),
      }),
    }),
  })
);
const catalog = {
  anthropic: {
    models: {
      [model]: { cost: { input: 2, output: 8, cache_read: 0.2 } },
      "unpriced-model": {},
    },
  },
};

const sourceAt = (url: string, adminKey: string | null = managerRef) =>
  adminKey === null ? { url } : { adminKey, url };

export const historyHarness = (
  context: TestContext,
  options: {
    rows: Row[];
    pageSize?: number;
    reconcileDays?: number;
    retentionDays?: number;
    pagePauseMs?: number;
    staleMinutes?: number;
    maxPageBytes?: number;
    maxPagesPerSync?: number;
    maxFileBytes?: number;
    historyCaFile?: string;
    historyIdSecretName?: string;
    historyIdSecretListed?: boolean;
    /** null: a source without a key. */
    adminKey?: string | null;
    secret?: (ref: string) => string;
    start?: boolean;
    path?: string;
    now?: number;
    timeZone?: string;
    managerOrigin?: string;
    state?: MemoryState;
    caller?: string | null;
    covers?: NonNullable<(typeof settings.schema.Type)["usageCovers"]>;
  }
) => {
  const directory =
    options.path === undefined
      ? mkdtempSync(fsPath.join(tmpdir(), "gateway-history-"))
      : undefined;
  if (directory !== undefined) {
    context.onTestFinished(() => {
      rmSync(directory, { recursive: true, force: true });
    });
  }
  const path =
    options.path ?? fsPath.join(directory ?? tmpdir(), "history.sqlite");
  const origin = options.managerOrigin ?? managerUrl;
  const requests: Query[] = [];
  const totals: Query[] = [];
  const control: HistoryControl = {
    fail: undefined,
    failOn: 1,
    failCountFrom: undefined,
    key: historyKey,
  };
  let priceRequests = 0;
  const time = { now: options.now ?? FIXTURE_NOW };
  type HarnessOptions = NonNullable<Parameters<typeof harness>[1]>;
  const optional: Mutable<
    Pick<HarnessOptions, "caller" | "state" | "startHistory">
  > = {};
  if (options.caller !== undefined) {
    optional.caller = options.caller;
  }
  if (options.state !== undefined) {
    optional.state = options.state;
  }
  if (options.start !== undefined) {
    optional.startHistory = options.start;
  }
  const history = {
    timeZone: options.timeZone ?? "UTC",
    historyPagePauseMs: options.pagePauseMs ?? 0,
    historyMaxPageBytes:
      options.maxPageBytes ?? historyDefaults.historyMaxPageBytes,
    historyMaxPagesPerSync:
      options.maxPagesPerSync ?? historyDefaults.historyMaxPagesPerSync,
    historyMaxFileBytes:
      options.maxFileBytes ?? historyDefaults.historyMaxFileBytes,
    historyRetentionDays: options.retentionDays ?? 400,
    historyStaleMinutes: options.staleMinutes ?? 10,
    ...(options.covers && { usageCovers: options.covers }),
  };
  const stub = harness(
    { "auth-files": { body: accountList } },
    {
      ...optional,
      historyCaFile: options.historyCaFile,
      historyIdSecretName: options.historyIdSecretName,
      historyIdSecretListed: options.historyIdSecretListed,
      historyFile: path,
      pricesUrl,
      history:
        options.reconcileDays === undefined
          ? history
          : { ...history, historyReconcileDays: options.reconcileDays },
      instances: [
        {
          ...instance,
          history: sourceAt(origin, options.adminKey),
        },
      ],
      now: () => time.now,
      secret:
        options.secret ?? ((ref) => (ref === managerRef ? control.key : KEY)),
      respond: (request) => {
        if (request.url.href === pricesUrl) {
          priceRequests += 1;
          assert.equal(request.method, "GET");
          assert.equal(request.authorization, undefined);
          return { body: catalog };
        }
        if (request.url.origin !== origin) {
          assert.equal(request.url.origin, instance.url);
          assert.equal(request.url.pathname, "/v0/management/auth-files");
          return { body: accountList };
        }
        assert.equal(request.method, "POST");
        assert.equal(
          request.url.pathname,
          "/v0/management/monitoring/analytics"
        );
        assert.equal(request.authorization, `Bearer ${control.key}`);
        const preview = decodePreview(request.body);
        if (preview._tag === "Some") {
          const { from_ms: from, to_ms: to } =
            preview.value.include.drilldown_preview;
          const [row] = options.rows
            .filter(
              ({ timestamp_ms }) => from <= timestamp_ms && timestamp_ms < to
            )
            .toSorted((a, b) => b.timestamp_ms - a.timestamp_ms || b.id - a.id);
          return {
            body: {
              drilldown_preview: {
                items: row === undefined ? [] : [row],
                has_more: false,
                next_before_ms: 0,
                next_before_id: 0,
              },
            },
          };
        }
        const query = decode(request.body);
        assert.equal(query.filters.include_failed, true);
        if (query.include.events_page.limit === 1) {
          totals.push(query);
          if (query.from_ms === control.failCountFrom) {
            return { status: 504, body: {} };
          }
          return {
            body: {
              events: {
                total_count: options.rows.filter(
                  ({ timestamp_ms }) =>
                    query.from_ms <= timestamp_ms && timestamp_ms < query.to_ms
                ).length,
              },
            },
          };
        }
        assert.equal(query.include.events_page.limit, 5000);
        requests.push(query);
        if (control.fail !== undefined && requests.length >= control.failOn) {
          return {
            status: control.fail,
            body: {
              error: `Failed for active@example.com at ${managerUrl} with ${control.key}`,
            },
          };
        }
        const cursor = query.include.events_page;
        const rows = options.rows
          .filter(
            (row) =>
              row.timestamp_ms >= query.from_ms &&
              row.timestamp_ms < query.to_ms &&
              (cursor.before_ms === undefined ||
                row.timestamp_ms < cursor.before_ms ||
                (row.timestamp_ms === cursor.before_ms &&
                  row.id < (cursor.before_id ?? 0)))
          )
          .toSorted((a, b) => b.timestamp_ms - a.timestamp_ms || b.id - a.id);
        const items = rows.slice(0, options.pageSize ?? cursor.limit);
        const last = items.at(-1);
        return {
          body: {
            events: {
              items,
              has_more: rows.length > items.length,
              next_before_ms: last?.timestamp_ms ?? 0,
              next_before_id: last?.id ?? 0,
            },
          },
        };
      },
    }
  );
  return {
    ...stub,
    path,
    control,
    requests,
    totals,
    priceRequests: () => priceRequests,
    time,
  };
};
