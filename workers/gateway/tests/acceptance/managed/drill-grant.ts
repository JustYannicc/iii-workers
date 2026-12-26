// Grant mode is selected by Watch's grant store being present before the
// managed pool starts. Active attempts hold every account out of routing.
import { randomUUID } from "node:crypto";

import { Schema } from "effect";
import { migrateGrantStore } from "watch/grants";

import type { Run } from "./context.ts";
import { marker } from "./drill-lib.ts";
import { query } from "./pg.ts";
import { POOL, send } from "./pools.ts";
import type { Answer, PoolsInstance } from "./pools.ts";
import { until } from "./processes.ts";

interface TurnResult {
  readonly answer: Answer;
  readonly transmissions: readonly Schema.JsonObject[];
}

type Lease = NonNullable<Awaited<ReturnType<Run["lease"]>>>;

interface GrantSetup {
  readonly a: PoolsInstance;
  readonly key: string;
  readonly account: string;
  readonly lease: Lease;
  readonly feed: readonly { readonly generation: string }[];
  readonly before: TurnResult;
}

interface HeldAccounts {
  readonly attempts: readonly {
    readonly account: string;
    readonly id: string;
  }[];
  readonly active: readonly {
    readonly account_id: string;
    readonly state: string;
  }[];
  readonly held: TurnResult;
}

const turn = async (
  run: Run,
  socket: string,
  key: string,
  label: string
): Promise<TurnResult> => {
  const mark = marker(label);
  const answer = await send(socket, {
    path: "/v1/chat/completions",
    key,
    body: {
      model: "proof-model",
      prompt_cache_key: `grant-${randomUUID()}`,
      messages: [
        {
          role: "user",
          content: `${run.canaries.prompt} (${run.canaries.name}) proof-marker:${mark}`,
        },
      ],
    },
  });
  await run.flushed();
  return {
    answer,
    transmissions: run.transmissions().filter((entry) => entry.marker === mark),
  };
};

const accountSchema = Schema.Struct({ account: Schema.String });
const selectedAccount = (turnResult: TurnResult) =>
  turnResult.transmissions[0] === undefined
    ? ""
    : Schema.decodeUnknownSync(accountSchema)(turnResult.transmissions[0])
        .account;

const startGrantMode = async (run: Run): Promise<GrantSetup | undefined> => {
  // Use Watch's real migration so the managed runtime detects a complete
  // store, then wires its real exclusion feed before it serves requests.
  await run.db.runPromise(migrateGrantStore);
  const a = await run.launch("a");
  await run.ready(a);
  const began = performance.now();
  // An initial read crossing :35 is superseded by a skipped tick.
  // Allow the next full scheduled observation and publication.
  await until("team-candidate", a.writer.candidate, 70_000, 1000);
  run.log(
    `team candidate confirmed after ${Math.round(performance.now() - began)} ms`
  );
  const key = await run.access.signIn({
    subject: "member-grant",
    team: "t-grant",
  });

  const before = await turn(run, a.socket, key, "grant-before");
  const account = selectedAccount(before);
  const lease = await run.lease();
  run.check(
    "grant mode starts with a current feed and a successful request",
    before.answer.status === 200 &&
      before.transmissions.length === 1 &&
      (account === "a1" || account === "a2") &&
      lease !== undefined,
    {
      status: before.answer.status,
      account,
      leaseGeneration: lease?.generation,
    }
  );
  if (!(account === "a1" || account === "a2") || lease === undefined) {
    return;
  }
  const feed = await query<{ generation: string }>(
    run.db,
    "SELECT generation::text AS generation FROM watch_grant_feed WHERE pool = $1",
    [POOL]
  );
  run.check(
    "the real router recorded its grant-feed generation",
    Number(feed[0]?.generation) === lease.generation,
    feed[0]
  );
  return { a, key, account, lease, feed, before };
};

const holdAccounts = async (
  run: Run,
  socket: string,
  key: string,
  generation: number
): Promise<HeldAccounts> => {
  const attempts = ["a1", "a2"].map((account) => ({
    account,
    id: randomUUID(),
  }));
  await Promise.all(
    attempts.map(
      async ({ account, id }) =>
        await query(
          run.db,
          `INSERT INTO watch_grant_attempts (
           attempt_id, pool, generation, account_id, grant_id, provider, state,
           created_at, updated_at, before_state, expected_state
         ) VALUES ($1, $2, $3, $4, $5, $6, 'prepared', $7, $7, $8, $9)`,
          [
            id,
            POOL,
            generation,
            account,
            `synthetic-grant-${id}`,
            "proof",
            Date.now(),
            JSON.stringify({ remainingGrantCount: 1, windows: [] }),
            JSON.stringify({ remainingGrantCount: 0, windows: [] }),
          ]
        )
    )
  );
  const held = await turn(run, socket, key, "grant-held");
  const active = await query<{ account_id: string; state: string }>(
    run.db,
    "SELECT account_id, state FROM watch_grant_attempts WHERE attempt_id = ANY($1::text[]) ORDER BY account_id",
    [attempts.map(({ id }) => id)]
  );
  run.check(
    "active grant attempts hold every account and prevent dispatch",
    held.answer.inventoryRefusal &&
      held.transmissions.length === 0 &&
      active.length === 2 &&
      active.every((row) => row.state === "prepared"),
    {
      status: held.answer.status,
      transmissions: held.transmissions.length,
      active,
    }
  );
  return { attempts, active, held };
};

const releaseAccount = async (
  run: Run,
  socket: string,
  key: string,
  attemptId: string,
  account: string,
  expectedAccount?: string
) => {
  await query(
    run.db,
    "UPDATE watch_grant_attempts SET state = 'reconciled', updated_at = $2 WHERE attempt_id = $1",
    [attemptId, Date.now()]
  );
  const answer = await turn(run, socket, key, `grant-release-${account}`);
  run.check(
    expectedAccount === undefined
      ? "traffic continues after all grant holds are released"
      : `releasing ${account} admits traffic only on ${expectedAccount}`,
    answer.answer.status === 200 &&
      answer.transmissions.length === 1 &&
      (expectedAccount === undefined ||
        selectedAccount(answer) === expectedAccount),
    {
      status: answer.answer.status,
      expectedAccount,
      routedAccount: selectedAccount(answer),
    }
  );
  return answer;
};

export const grantDrill = async (run: Run) => {
  const setup = await startGrantMode(run);
  if (setup === undefined) {
    return { result: "blocked: no successful grant-mode startup" };
  }
  const { a, key, account, lease, feed, before } = setup;
  const held = await holdAccounts(run, a.socket, key, lease.generation);
  const first = held.attempts.find((attempt) => attempt.account === "a1");
  const second = held.attempts.find((attempt) => attempt.account === "a2");
  if (first === undefined || second === undefined) {
    throw new Error("grant fixture did not create both accounts");
  }
  const oneReleased = await releaseAccount(
    run,
    a.socket,
    key,
    first.id,
    "a1",
    "a1"
  );
  const allReleased = await releaseAccount(run, a.socket, key, second.id, "a2");
  return {
    initiallySelected: account,
    generation: lease.generation,
    feedGeneration: Number(feed[0]?.generation),
    before: before.answer.status,
    held: {
      status: held.held.answer.status,
      transmissions: held.held.transmissions.length,
      active: held.active,
    },
    oneReleased: {
      status: oneReleased.answer.status,
      account: selectedAccount(oneReleased),
    },
    allReleased: {
      status: allReleased.answer.status,
      account: selectedAccount(allReleased),
    },
  };
};
