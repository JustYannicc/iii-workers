// The fullest call of each write of the table, for what stands in there.ts.
import type { Schema } from "effect";

import type { Entry } from "../src/api-table.ts";
import { asksOf } from "../src/api-writes.ts";
import type { apiWrite } from "../src/contracts.ts";
import { SIDE } from "./there.ts";

type Call = typeof apiWrite.input.Type;

/** An id Zendesk has a record of in there.ts, by placeholder or field, and what it is called. */
const IDS = new Map([
  ["group_id", "360"],
  ["macro_id", "3"],
  ["merged_ticket_id", "8"],
  ["organization_id", "12"],
  ["side_conversation_id", SIDE],
  ["suspended_ticket_id", "5"],
  ["ticket_id", "7"],
  ["view_id", "50"],
]);
const CALLED = new Map([
  ["copied in", "nobody"],
  ["merged copied in", "agent77@example.com"],
  ["merged requester", "agent905@example.com"],
  ["merged ticket", "Again"],
  ["requester", "ada@example.com"],
  ["sender", "ada@example.com"],
  ["suspended ticket", "Printer jam"],
  ["ticket", "Printer jam"],
]);

const VALUES = new Map<string, typeof Schema.Json.Type>([
  ["a list of email addresses", ["di@example.com", "cy@example.com"]],
  ["an id", 8],
  ["open or closed", "closed"],
  ["true or false", false],
]);

/** The fullest call of an entry; each text holds its field's name, so it is found in the line. */
export const callOf = (entry: Entry): Call => ({
  fields: Object.fromEntries(
    Object.entries(entry.fields).map(([name, kind]) => [
      name,
      VALUES.get(kind.takes) ?? `x-${name}`,
    ])
  ),
  method: entry.method,
  now: Object.fromEntries(
    asksOf(entry).map(({ thing }) => [thing, CALLED.get(thing) ?? "Support"])
  ),
  path: `/api/v2${entry.path.replaceAll(/\{(?<name>\w+)\}/gu, (_, name: string) => IDS.get(name) ?? "")}`,
});
