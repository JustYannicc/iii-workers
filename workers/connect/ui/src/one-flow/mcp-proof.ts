// What connect's last real check of an MCP account shows, in the four states every account has: its
// server lists its tools for the sign-in, and that is what Connected means here too.
import { refuses } from "../mcp-accounts.ts";
import type { McpAccountRow } from "../mcp-accounts.ts";
import type { Mutable } from "../suites.ts";
import type { Fix, Status } from "./status.ts";

const ASK: Fix = { does: "check" };

/** What a row says of its proof, added here or set up by hand alike. */
export type McpProven = Pick<
  McpAccountRow,
  "last_error" | "proof" | "proved_at" | "state"
>;

const MISSED_FOR_MS = 60_000;

/**
 * Whether a check asked for on this page a moment ago was not made: said for a minute, or until the
 * account has worked since, as where another check was under way.
 */
export const missedNow = (
  at: number | undefined,
  now: number,
  { proved_at: worked }: Pick<McpAccountRow, "proved_at">
): boolean =>
  at !== undefined &&
  now - at < MISSED_FOR_MS &&
  (worked === undefined || Date.parse(worked) < at);

/** Whether its server can be asked now: connect asks only an account its client has connected. */
export const canAsk = ({ state }: Pick<McpAccountRow, "state">): boolean =>
  state === "connected";

/**
 * How an account stands whose sign-in is its client's to keep: connected, connecting or with its
 * server away. In any other state it needs its person first, and `plain` says so.
 */
export const provenStatus = (
  row: McpProven,
  {
    checks,
    missed,
    name,
    plain,
    refused,
  }: {
    /** Whether Check now asks for this account. */
    readonly checks: boolean;
    /** Whether a check asked for just now was not made. */
    readonly missed: boolean;
    /** Who has to answer. */
    readonly name: string;
    /** What the state alone says. */
    readonly plain: Status;
    /** What helps where its server refuses it, when a new sign-in can start. */
    readonly refused: Fix | undefined;
  }
): Status => {
  const { last_error: said, proof, proved_at: at, state } = row;
  const status: Mutable<Status> = {};
  if (at !== undefined) {
    status.workedAt = Date.parse(at);
  }
  if (missed) {
    status.unanswered = true;
  }
  const ask = checks ? ASK : undefined;
  // It stands until something works, whatever its client is doing meanwhile.
  if (refuses(row)) {
    const fix = (proof === "refused" ? refused : undefined) ?? ask;
    if (fix !== undefined) {
      status.fix = fix;
    }
    status.said = said ?? `${name} refuses this account.`;
    return { ...status, state: "error" };
  }
  if (state === "unavailable") {
    return { ...status, ...plain };
  }
  if (state !== "connected") {
    return plain;
  }
  if (proof === "proved") {
    return { ...status, state: "connected" };
  }
  if (proof === "unreachable") {
    return at === undefined
      ? {
          ...status,
          said: `${name} hasn't confirmed this account yet. iii keeps trying.`,
          state: "checking",
        }
      : { ...status, state: "connected", unanswered: true };
  }
  if (missed) {
    return status;
  }
  return { said: "This account hasn't been checked yet." };
};
