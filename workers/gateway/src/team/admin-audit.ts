import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import type { Reply } from "../pool-http.ts";
import { Slot } from "../pool-sign-in.ts";

type Action =
  | "sign-in.status"
  | "sign-in.start"
  | "sign-in.complete"
  | "models.read"
  | "models.set-enabled"
  | "keys.list"
  | "keys.revoke";
const actions = new Map<string, Action>([
  ["/pool/v1/sign-in/status", "sign-in.status"],
  ["/pool/v1/sign-in/start", "sign-in.start"],
  ["/pool/v1/sign-in/complete", "sign-in.complete"],
  ["/pool/v1/models/policy", "models.read"],
  ["/pool/v1/models/set-enabled", "models.set-enabled"],
  ["/access/v1/keys/list", "keys.list"],
  ["/access/v1/keys/revoke", "keys.revoke"],
] as const);

interface Entry {
  readonly actor: string;
  readonly action: Action;
  readonly account: string | null;
  readonly outcome: "ok" | "blocked" | "refused" | "uncertain";
}
export type RecordAdmin = (entry: Entry) => Promise<void>;

const initialize = Effect.gen(function* prepare() {
  const sql = yield* SqlClient.SqlClient;
  const [tables] = yield* sql<{ legacy: boolean; ready: boolean }>`SELECT
    to_regclass('pool_sign_in_audit') IS NOT NULL AS legacy,
    to_regclass('pool_admin_audit') IS NOT NULL AS ready`;
  if (tables?.ready === true) {
    return;
  }
  if (tables?.legacy === true) {
    // Original rows recorded permission to start a step, never its outcome.
    yield* sql`ALTER TABLE pool_sign_in_audit RENAME TO pool_admin_audit`;
    yield* sql`ALTER TABLE pool_admin_audit RENAME COLUMN occurred_at TO at`;
    yield* sql`ALTER TABLE pool_admin_audit DROP CONSTRAINT pool_sign_in_audit_action_check,
      ADD COLUMN account text, ADD COLUMN outcome text NOT NULL DEFAULT 'uncertain'`;
    yield* sql`UPDATE pool_admin_audit SET action='sign-in.' || action`;
    yield* sql`ALTER TABLE pool_admin_audit ALTER COLUMN outcome DROP DEFAULT`;
  } else {
    yield* sql`CREATE TABLE pool_admin_audit(
      pool text NOT NULL, actor text NOT NULL, action text NOT NULL, account text,
      outcome text NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp())`;
  }
  yield* sql`ALTER TABLE pool_admin_audit
    ADD CHECK(action IN ('sign-in.status','sign-in.start','sign-in.complete','models.read','models.set-enabled','keys.list','keys.revoke')),
    ADD CHECK(outcome IN ('ok','blocked','refused','uncertain'))`;
});

export const adminJournal = (token: Generation) =>
  Effect.gen(function* open() {
    const sql = yield* SqlClient.SqlClient;
    yield* fenced(token, initialize);
    return ({ actor, action, account, outcome }: Entry) =>
      fenced(
        token,
        sql`INSERT INTO pool_admin_audit(pool,actor,action,account,outcome)
      VALUES (${token.pool},${actor},${action},${account},${outcome})`
      ).pipe(Effect.asVoid);
  });

const version = Schema.is(Schema.Struct({ revision: Schema.Int }));
const target = Schema.is(Schema.Struct({ account: Slot }));
const outcome = (status: number): Entry["outcome"] => {
  if (status === 200) {
    return "ok";
  }
  if (status === 409) {
    return "blocked";
  }
  return status >= 500 ? "uncertain" : "refused";
};

export const recordOutcome = async (
  record: RecordAdmin,
  actor: string,
  path: string,
  body: Schema.Json,
  reply: Reply
) => {
  const action = actions.get(path);
  if (action === undefined) {
    throw new Error("Unknown administration action");
  }
  // Effective changes already have a row in the router's transaction.
  if (
    action === "models.set-enabled" &&
    reply.status === 200 &&
    version(body) &&
    version(reply.body) &&
    reply.body.revision !== body.revision
  ) {
    return;
  }
  const account =
    action.startsWith("sign-in.") && target(body) ? body.account : null;
  await record({ actor, action, account, outcome: outcome(reply.status) });
};
