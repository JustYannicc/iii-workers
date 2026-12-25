// The fullest call of each write of the table, for what stands in there.ts.
import type { Schema } from "effect";

import type { Entry } from "../src/api-table.ts";
import type { apiSend } from "../src/contracts.ts";

type Call = typeof apiSend.input.Type;

/** What each placeholder and id stands for in there.ts. */
export const IDS = new Map([
  ["annotation_id", "7"],
  ["folder_uid", "f1"],
  ["name", "Out of hours"],
  ["parentUid", "f2"],
]);
const UIDS = [
  ["/api/dashboards/", "d1"],
  ["/api/library-elements/", "l1"],
  ["/api/playlists/", "p1"],
  ["/api/v1/provisioning/alert-rules/", "r1"],
  ["/api/v1/provisioning/contact-points/", "cp1"],
] as const;

const VALUES = new Map<string, typeof Schema.Json.Type>([
  ["a list of email addresses", ["di@example.com"]],
  ["a list of texts", ["deploy"]],
  [
    "a list of time intervals as Grafana writes them",
    [{ weekdays: ["saturday"] }],
  ],
  ["a time in epoch milliseconds, above 0", 1000],
  ["a whole number above 0", 4],
  ["true or false", true],
]);

/** What there.ts has beside names, by what `now` calls it: lists whose place a field's takes, a parent. */
export const OTHERS = new Map([
  ["its addresses", "bo@example.com"],
  ["its tags", '["deploy","old"]'],
  ["its time intervals", '[{"weekdays":["sunday"]}]'],
  ["old parent", "Above"],
]);

/** The fullest call of an entry; each text holds its field's name, so it is found in the line. */
export const callOf = (entry: Entry): Call => ({
  fields: Object.fromEntries(
    Object.entries(entry.fields).map(([name, kind]) => [
      name,
      IDS.get(name) ?? VALUES.get(kind.takes) ?? `x-${name}`,
    ])
  ),
  method: entry.method,
  now: Object.fromEntries(
    entry.named.map(({ thing }) => [thing, OTHERS.get(thing) ?? "Platform"])
  ),
  path: entry.path.replaceAll(/\{(?<name>\w+)\}/gu, (_, name: string) =>
    encodeURIComponent(
      IDS.get(name) ??
        UIDS.find(([prefix]) => entry.path.startsWith(prefix))?.[1] ??
        ""
    )
  ),
});
