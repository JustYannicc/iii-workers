// A fake of the Google Health API v4 over data held in memory, answering in the shapes of
// Google's discovery document (revision 20261209): identity, paired devices, data points listed
// newest first with day filters and page tokens, reconciled, and daily roll-ups of total
// calories. The tests and the stand-in's fake (fake.ts) both answer from it. Made-up data only.
import type { Answer, Sent } from "connect/testing";

import { addDays, dateOf, objectAt, textAt } from "../src/points.ts";
import { dayOfPoint } from "../src/records.ts";
import { payloadField } from "../src/types.ts";

type Json = Record<string, unknown>;

export interface HealthData {
  readonly identity?: Json;
  readonly devices?: readonly Json[];
  /** Data points per data type, in any order. */
  readonly points?: Readonly<Record<string, readonly Json[]>>;
  /** Total calories per day, YYYY-MM-DD → kcal. */
  readonly totals?: Readonly<Record<string, number>>;
  /** Answer every request as Google does for an account without Google Health. */
  readonly notLinked?: boolean;
}

const ok = (body: unknown): Answer => ({ body, status: 200 });

export const notLinked: Answer = {
  body: {
    error: {
      code: 400,
      details: [
        {
          "@type": "type.googleapis.com/google.rpc.ErrorInfo",
          domain: "health.googleapis.com",
          metadata: { redirect_uri: "https://fitbit.google.com/auth/signup" },
          reason: "ACCOUNT_NOT_LINKED",
        },
      ],
      message: "The user has not linked a Google Health account.",
      status: "FAILED_PRECONDITION",
    },
  },
  status: 400,
};

const invalid = (message: string): Answer => ({
  body: { error: { code: 400, message, status: "INVALID_ARGUMENT" } },
  status: 400,
});

/** The day range a filter names, as the fake reads it: `field >= "day" AND field < "day"`. */
const rangeOf = (filter: string | undefined) => {
  let from: string | undefined;
  let before: string | undefined;
  for (const match of (filter ?? "").matchAll(
    /(?<field>[a-z_.]+) (?<op>>=|<) "(?<value>[^"]+)"/gu
  )) {
    const value = match.groups?.value?.slice(0, 10);
    if (match.groups?.op === ">=") {
      from = value;
    } else {
      before = value;
    }
  }
  return { before, from };
};

const startOf = (point: Json, type: string): string => {
  const payload = objectAt(point, payloadField(type));
  return (
    textAt(objectAt(payload, "interval"), "startTime") ??
    textAt(objectAt(payload, "sampleTime"), "physicalTime") ??
    dayOfPoint(point, type) ??
    ""
  );
};

const SESSIONS = new Set(["sleep", "exercise"]);

const list = (
  data: HealthData,
  type: string,
  sent: Sent,
  reconcile: boolean
) => {
  const query = sent.query ?? {};
  if (
    SESSIONS.has(type) &&
    type === "sleep" &&
    query.dataSourceFamily !== undefined
  ) {
    return invalid(
      "Filtering by data source family is not supported for sleep."
    );
  }
  const { before, from } = rangeOf(query.filter);
  const matching = (data.points?.[type] ?? [])
    .filter((point) => {
      const day = dayOfPoint(point, type) ?? "";
      return (
        (from === undefined || day >= from) &&
        (before === undefined || day < before)
      );
    })
    .toSorted((a, b) => startOf(b, type).localeCompare(startOf(a, type)));
  const most = SESSIONS.has(type) ? 25 : 10_000;
  const size = Math.min(
    Number(query.pageSize ?? (SESSIONS.has(type) ? 25 : 1440)),
    most
  );
  const at = Number(query.pageToken ?? "0");
  if (!Number.isInteger(at) || at < 0) {
    return invalid("Invalid page token.");
  }
  const page = matching
    .slice(at, at + size)
    .map((point) =>
      reconcile
        ? Object.fromEntries(
            Object.entries(point).flatMap(([key, value]) =>
              key === "dataSource"
                ? []
                : [[key === "name" ? "dataPointName" : key, value]]
            )
          )
        : point
    );
  return ok({
    dataPoints: page,
    nextPageToken: at + size < matching.length ? String(at + size) : "",
  });
};

const dayOfCivil = (civil: Json | undefined) =>
  dateOf(objectAt(civil, "date")) ?? "";

const civil = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return { date: { day: date, month, year }, time: {} };
};

const rollUp = (data: HealthData, type: string, sent: Sent) => {
  if (type !== "total-calories") {
    return ok({ rollupDataPoints: [] });
  }
  const range = objectAt(sent.body, "range");
  const start = dayOfCivil(objectAt(range, "start"));
  const end = dayOfCivil(objectAt(range, "end"));
  const days: Json[] = [];
  for (let day = start; day < end; day = addDays(day, 1)) {
    const kcal = data.totals?.[day];
    if (kcal !== undefined) {
      days.push({
        civilEndTime: civil(addDays(day, 1)),
        civilStartTime: civil(day),
        totalCalories: { kcalSum: kcal },
      });
    }
  }
  return ok({ nextPageToken: "", rollupDataPoints: days.toReversed() });
};

/** Google Health's answer to one request, or undefined for a route it does not have. */
export const answerHealth = (
  data: HealthData,
  sent: Sent
): Answer | undefined => {
  if (data.notLinked === true) {
    return notLinked;
  }
  if (sent.method === "GET" && sent.path === "/v4/users/me/identity") {
    return ok(data.identity ?? {});
  }
  if (sent.method === "GET" && sent.path === "/v4/users/me/pairedDevices") {
    return ok({ nextPageToken: "", pairedDevices: data.devices ?? [] });
  }
  const route =
    /^\/v4\/users\/me\/dataTypes\/(?<type>[a-z0-9-]+)\/dataPoints(?<method>:[a-zA-Z]+)?$/u.exec(
      sent.path
    )?.groups;
  if (route?.type === undefined) {
    return undefined;
  }
  if (sent.method === "GET" && route.method === undefined) {
    return list(data, route.type, sent, false);
  }
  if (sent.method === "GET" && route.method === ":reconcile") {
    return list(data, route.type, sent, true);
  }
  if (sent.method === "POST" && route.method === ":dailyRollUp") {
    return rollUp(data, route.type, sent);
  }
  return undefined;
};
