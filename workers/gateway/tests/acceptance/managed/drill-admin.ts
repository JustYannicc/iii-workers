import { post } from "./access/http.ts";
// A device session for a real Access administrator must be refused by each
// managed administrator row, with a refusal recorded by the Pools worker.
import type { Run } from "./context.ts";
import { query } from "./pg.ts";
import { POOL } from "./pools.ts";

const rows = [
  {
    action: "keys.list",
    path: "/access/v1/keys/list",
    body: { offset: 0 },
  },
  {
    action: "keys.revoke",
    path: "/access/v1/keys/revoke",
    body: { credential: "00000000-0000-4000-8000-000000000000" },
  },
  {
    action: "sign-in.start",
    path: "/pool/v1/sign-in/start",
    body: { account: "proof" },
  },
  {
    action: "sign-in.complete",
    path: "/pool/v1/sign-in/complete",
    body: {
      account: "proof",
      callback:
        "http://127.0.0.1:54321/callback?code=synthetic&state=synthetic",
    },
  },
  {
    action: "sign-in.status",
    path: "/pool/v1/sign-in/status",
    body: { account: "proof" },
  },
  {
    action: "accounts.disconnect",
    path: "/pool/v1/accounts/disconnect",
    body: { account: "proof" },
  },
  {
    action: "models.set-enabled",
    path: "/pool/v1/models/set-enabled",
    body: {
      provider: "proof",
      model: "proof-model",
      enabled: false,
      revision: 0,
    },
  },
  {
    action: "models.read",
    path: "/pool/v1/models/policy",
    body: {},
  },
] as const;

export const adminDrill = async (run: Run) => {
  const pool = await run.launch("a");
  await run.ready(pool);
  const subject = "admin-member";
  await run.access.addAdmin(subject, "t-one");
  const device = await run.access.deviceLogin(subject, "t-one");
  const deliverySnapshot = await run.deliveries();
  const ledgerBefore = deliverySnapshot.ledger.length;
  const transmissionsBefore = run.transmissions().length;

  await Promise.all(
    rows.map(async (row) => {
      const answer = await post(
        pool.socket,
        row.path,
        row.body,
        device.session
      );
      run.check(
        `${row.action}: device session is refused by managed row`,
        answer.status === 403 &&
          JSON.stringify(answer.body) === '{"error":"access_denied"}',
        { status: answer.status }
      );
    })
  );

  const administrator = await run.access.adminSignIn(subject, "t-one");
  const positiveRead = await post(
    pool.socket,
    "/pool/v1/models/policy",
    {},
    administrator
  );
  run.check(
    "the same member's administrator session opens a managed read",
    positiveRead.status === 200,
    { status: positiveRead.status }
  );

  const audit = await query<{ action: string; outcome: string }>(
    run.db,
    "SELECT action,outcome FROM pool_admin_audit WHERE pool=$1 ORDER BY at,action",
    [POOL]
  );
  const refused = audit.filter((entry) => entry.outcome === "refused");
  const successfulReads = audit.filter(
    (entry) => entry.action === "models.read" && entry.outcome === "ok"
  );
  run.check(
    "each refusal is recorded by the Pools administrator gate",
    refused.length === rows.length &&
      rows.every((row) =>
        refused.some((entry) => entry.action === row.action)
      ) &&
      successfulReads.length === 1,
    audit.map((entry) => ({ action: entry.action, outcome: entry.outcome }))
  );
  const after = await run.deliveries();
  run.check(
    "administrator refusals do not create model usage",
    after.ledger.length === ledgerBefore &&
      run.transmissions().length === transmissionsBefore,
    {
      ledgerDelta: after.ledger.length - ledgerBefore,
      transmissionDelta: run.transmissions().length - transmissionsBefore,
    }
  );
  return { rows: rows.length, audit: audit.length };
};
