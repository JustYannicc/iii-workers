// What the cluster tests and the live check share: an entity whose handler counts its runs and
// its overlap, a workflow with one activity, and SingleRunner on the `database` worker's client.
import { NodeCrypto } from "@effect/platform-node";
import { Effect, Layer, Schema } from "effect";
import {
  ClusterSchema,
  ClusterWorkflowEngine,
  Entity,
  SingleRunner,
} from "effect/cluster";
import { Rpc } from "effect/rpc";
import type { SqlClient } from "effect/sql";
import { Activity, Workflow } from "effect/workflow";

/** What ran, counted across every runner of one test or script. */
export interface Runs {
  deposits: number;
  activities: number;
  running: number;
  overlap: number;
}

export const makeRuns = (): Runs => ({
  activities: 0,
  deposits: 0,
  overlap: 0,
  running: 0,
});

/** Persisted, keyed by `ref`: a repeat with the same ref is answered from the stored reply. */
export const Deposit = Rpc.make("Deposit", {
  payload: { amount: Schema.Int, ref: Schema.String },
  primaryKey: ({ ref }) => ref,
  success: Schema.Int,
}).annotate(ClusterSchema.Persisted, true);

export const Account = Entity.make("Account", [Deposit]);

/** The balance lives in the entity's memory; a restart starts it at zero again. */
export const accountLayer = (runs: Runs) =>
  Account.toLayer(
    Effect.sync(() => {
      let balance = 0;
      return Account.of({
        Deposit: ({ payload }) =>
          Effect.gen(function* deposit() {
            runs.deposits += 1;
            runs.running += 1;
            runs.overlap = Math.max(runs.overlap, runs.running);
            // A yield lets another message in, if the entity let two run at once.
            yield* Effect.yieldNow;
            balance += payload.amount;
            runs.running -= 1;
            return balance;
          }),
      });
    })
  );

export const Transfer = Workflow.make("Transfer", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});

export const transferLayer = (runs: Runs) =>
  Transfer.toLayer(({ id }) =>
    Effect.gen(function* transfer() {
      const moved = yield* Activity.make({
        execute: Effect.sync(() => {
          runs.activities += 1;
          return 7;
        }),
        name: "move",
        success: Schema.Int,
      });
      return `${id}: moved ${moved}`;
    })
  );

/**
 * SingleRunner with cluster's SQL storage on the given SqlClient, polling fast enough for a test,
 * and Effect's workflow engine on top.
 */
export const singleRunner = <E, R>(
  sql: Layer.Layer<SqlClient.SqlClient, E, R>
) =>
  ClusterWorkflowEngine.layer.pipe(
    Layer.provideMerge(
      SingleRunner.layer({
        shardingConfig: {
          entityMessagePollInterval: "100 millis",
          shardsPerGroup: 4,
        },
      })
    ),
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provideMerge(sql)
  );
