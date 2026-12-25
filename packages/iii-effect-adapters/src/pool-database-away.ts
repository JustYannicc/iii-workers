// What passes by itself: a PostgreSQL that restarts or is full, and a line
// that drops. A refused login, a missing grant or database, an untrusted
// certificate, a server that became read-only and a name that does not exist
// never count.
import { Schema } from "effect";
import type { SqlError } from "effect/sql";

const code = <const Codes extends readonly string[]>(codes: Codes) =>
  Schema.is(Schema.Struct({ code: Schema.Literals(codes) }));

// Shutting down, just crashed, or starting up and in recovery.
const restarting = code(["57P01", "57P02", "57P03"]);
const full = code(["53300"]);
// EAI_AGAIN means that the resolver gave no answer. ENOTFOUND is an answer:
// the name does not exist.
const unreachable = code([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ETIMEDOUT",
]);
// The pinned driver's own words. It wraps invalid settings and TLS errors as
// connection errors too, so the kind of error alone proves nothing.
const dropped = new Set([
  "PgConnection: Connection timed out",
  "PgConnection: Connection closed during startup",
]);

/**
 * Why the database is away for now: `full` when it has no connection left,
 * also when this login's own limit is used up. Undefined for any other error.
 * It says nothing about a lease: only a confirmed renewal extends one.
 */
export const databaseAway = ({ reason }: SqlError.SqlError) => {
  if (full(reason.cause)) {
    return "full";
  }
  return restarting(reason.cause) ||
    (reason._tag === "ConnectionError" &&
      (unreachable(reason.cause) || dropped.has(reason.message)))
    ? "unreachable"
    : undefined;
};
