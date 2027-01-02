import { createHash } from "node:crypto";

import { Effect, Option, Struct } from "effect";

import type { guardStatus, mcpServersList } from "./callees.ts";
import type { McpManualAccount } from "./contracts.ts";
import type { inventory } from "./mcp-inventory.ts";
import { proposalFrom, takenAddresses } from "./mcp-proposals.ts";
import { hrefOf } from "./mcp-server-address.ts";
import type { Added } from "./mcp-server-records.ts";
import { Operator } from "./operator.ts";

export type View = typeof mcpServersList.output.Type;
type Server = View["servers"][number];
type Guard = typeof guardStatus.output.Type;

export const canHold = (guard: Guard | undefined) =>
  guard?.hooked === true &&
  guard.mode === "default_deny" &&
  guard.held_servers !== undefined;

export const meetsPolicy = (
  mode: "on" | "public_only",
  view: View | undefined
) => mode === "on" || view?.private_addresses === "refuse";

export const sameEntry = (entry: Server, active: Added) =>
  entry.manual === true &&
  entry.transport === "http" &&
  entry.fingerprint === active.fingerprint &&
  hrefOf(entry.target) === active.address;

export const missingRevision = (active: Added) =>
  createHash("sha256").update(active.mark).digest("hex");

const additionsEnabled = (
  view: View | undefined,
  guard: Guard | undefined,
  mode: "on" | "public_only"
) => view !== undefined && canHold(guard) && meetsPolicy(mode, view);

export const holds = (status: Guard | undefined, server: string) =>
  canHold(status) && status?.held_servers?.includes(server) === true;

/** No second client or guard call. A stopped removal can have only the guard left. */
export const serverRows = Effect.fn("connect.mcpServerRows")(
  function* serverRows({
    view,
    guard,
    manual,
    book,
  }: Effect.Success<typeof inventory>) {
    const status = Option.getOrUndefined(guard);
    const rows = new Map<string, typeof McpManualAccount.Type>();
    for (const { row } of manual.values()) {
      rows.set(
        row.server,
        holds(status, row.server) ? { ...row, asks_every_time: true } : row
      );
    }
    if (!book) {
      return { rows };
    }
    const { names, open } = book;
    const taken = view ? takenAddresses(view) : new Set<string>();
    const listed = Map.groupBy(view?.servers ?? [], ({ name }) => name);
    for (const [server, { active, host }] of Object.entries(names)) {
      if (!active) {
        continue;
      }
      taken.add(active.address);
      const row = rows.get(server);
      const [entry, duplicate] = listed.get(server) ?? [];
      const common = {
        added_here: true as const,
        host,
      };
      if (row && entry && !duplicate && sameEntry(entry, active)) {
        rows.set(server, {
          ...row,
          ...common,
        });
      } else if (!entry && !row) {
        rows.set(server, {
          ...common,
          ...(holds(status, server) && { asks_every_time: true as const }),
          server,
          state: view ? "not_listed" : "unknown",
          revision: missingRevision(active),
          auth: "none",
          actions: [],
          blocked: "cant_check",
          pending: false,
          approved: false,
        });
      }
    }
    const proposed = open
      .filter(
        ({ id, address }) =>
          !taken.has(address) && proposalFrom(book, id) !== undefined
      )
      .map((item) => Struct.omit(item, ["agent"]));
    const enabled = additionsEnabled(view, status, (yield* Operator).mcpAdd);
    return {
      rows,
      ...(enabled && { can_add: true as const }),
      ...(proposed.length > 0 && { proposed }),
    };
  }
);
