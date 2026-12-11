import type { Area } from "../types.ts";

// Engine runs here kill a worker, leave a queue definition, or need iii's `database` worker, so
// they ran on a scratch engine (iii 0.27.1 with the stock `database` 0.6.8 and `queue` 0.22.5).
const SCRATCH =
  "Ran on a scratch engine (iii 0.27.1 with the stock `database` 0.6.8 and `queue` 0.22.5 workers).";

export const area: Area = {
  title: "Cluster",
  rows: [
    {
      id: "entity-make-across-workers",
      capability:
        "`Entity.make` across workers (messages for one id run in order)",
      onIii:
        "An entity's client needs `Sharding`. iii does it another way: a function fed by a `fifo` queue grouped by the id runs one message per id at a time, in the order sent, with the entity's data in `state`.",
      backedBy:
        '`queue::define` with `type: "fifo"` and `message_group_field`, `engine::queue::enqueue`, `state::*`',
      adapter: "none: a `fifo` config of `defineQueue`",
      status: "does-not-fit",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-cluster-fifo.ts"],
        source: [
          "effect/src/cluster/Entity.ts",
          "packages/iii-effect-adapters/src/queue.ts",
        ],
        unverified:
          "The run kept balances in the consumer's memory, not in `state`; the queue's ordering is what it shows.",
        note: `${SCRATCH} Ten deposits each to two accounts through \`defineQueue\`: grouped, both balances were right and each account's deposits ran in the order sent; through a \`standard\` queue, 15 of 55 on each.`,
      },
    },
    {
      id: "cluster-entities-and-singletons-inside-one",
      capability:
        "Cluster entities and singletons inside one worker (`TestRunner`, or `SingleRunner` with SQL)",
      onIii:
        "They run in the worker's process, one message per entity id at a time, and the engine sees none of the entity traffic. With `SingleRunner` on the `database` worker, stored replies answer a repeated message after a restart.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-cluster.ts"],
        test: [
          "packages/iii-effect-adapters/tests/map-cluster-runners.test.ts",
        ],
        source: [
          "effect/src/cluster/TestRunner.ts",
          "effect/src/cluster/SingleRunner.ts",
        ],
        note: `${SCRATCH} The tests run \`TestRunner\` behind a served function, and \`SingleRunner\` on the stand-in of the \`database\` worker.`,
      },
    },
    {
      id: "sharding-and-runners",
      capability:
        "`Sharding` and runners (`SocketRunner`, `HttpRunner`, `RunnerHealth`)",
      onIii:
        "The engine gives a function id one host and no failover, so there is nothing to shard across.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-cluster-owner.ts"],
        source: ["effect/src/cluster/Sharding.ts"],
        note: `${SCRATCH} Two workers under different names offered one id: 20 of 20 calls went to the first; after it was killed, calls failed with \`function_not_found\` while the second stayed connected. The stock \`mesh\` worker on its current main shares a worker across engines under a namespace per machine, which is routing, not replicas.`,
      },
    },
    {
      id: "singleton-make",
      capability: "`Singleton.make`",
      onIii:
        "It needs `Sharding`; inside one worker it runs on `SingleRunner`. Across workers iii already gives one owner: one worker instance owns its functions, because the engine refuses a second.",
      backedBy: "the engine's function registry",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-cluster-owner.ts"],
        test: [
          "packages/iii-effect-adapters/tests/map-cluster-runners.test.ts",
        ],
        source: ["effect/src/cluster/Singleton.ts"],
        note: SCRATCH,
      },
    },
    {
      id: "clustercron-make",
      capability: "`ClusterCron.make`",
      onIii:
        "It needs `Sharding`. `schedule` does the job on the engine's cron; its `missed` option runs once for all missed fires, where ClusterCron with `calculateNextRunFromPrevious` runs each one in order.",
      backedBy: "`cron::on-tick`",
      adapter: "`iii-effect-adapters/schedule`",
      status: "does-not-fit",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/schedule.ts"],
        source: ["effect/src/cluster/ClusterCron.ts"],
        unverified:
          "`ClusterCron` itself was not run, inside a worker or otherwise; the engine run is the schedule adapter's `missed` option.",
      },
    },
    {
      id: "deliverat",
      capability: "`DeliverAt`",
      onIii:
        "The queue has no per-message delay. A delayed message is the one-shot timer under Scheduling.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: [
          "effect/src/cluster/DeliverAt.ts",
          "effect/src/cluster/SqlMessageStorage.ts",
          "packages/iii-effect-adapters/src/queue.ts",
        ],
        unverified:
          "Nothing was run: neither a delayed enqueue (the queue worker's `engine::queue::enqueue` takes no delay field) nor a `DeliverAt` message on `SingleRunner`, whose SQL storage holds it back until its time.",
        note: "The queue worker on its current main still takes no delay on enqueue; `delaySeconds` in a subscriber's config is accepted for parity and not read.",
      },
    },
    {
      id: "messagestorage-runnerstorage-on-state",
      capability: "`MessageStorage`, `RunnerStorage` on `state`",
      onIii:
        "They need transactions across keys and queries by shard, and `state` has one atomic step on one key.",
      backedBy: "`state::*`",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: [
          "effect/src/cluster/MessageStorage.ts",
          "effect/src/cluster/RunnerStorage.ts",
          "packages/iii-effect/src/state.ts",
        ],
        unverified: "No storage on `state` was written or run.",
      },
    },
    {
      id: "sqlmessagestorage-sqlrunnerstorage",
      capability: "`SqlMessageStorage`, `SqlRunnerStorage`",
      onIii:
        "Cluster's SQL storage in the engine's database, with `nested: \"join\"` for its migrations: six `cluster_` tables.",
      backedBy: "`database::*`",
      adapter: "none beyond the `SqlClient` adapter",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-cluster.ts"],
        test: [
          "packages/iii-effect-adapters/tests/map-cluster-runners.test.ts",
        ],
        source: [
          "effect/src/cluster/SqlMessageStorage.ts",
          "effect/src/cluster/SqlRunnerStorage.ts",
        ],
        note: `${SCRATCH} On the stand-in, which has no busy timeout, shutdown logs "Could not release shards, retrying" with \`LockTimeoutError\` and then succeeds; on the worker (5-second busy timeout) it did not appear.`,
      },
    },
    {
      id: "clusterworkflowengine",
      capability: "`ClusterWorkflowEngine`",
      onIii:
        "Effect's most tested workflow engine, with SQL storage polled every 10 seconds by default and nothing visible in the engine. A finished workflow answers from storage after a restart.",
      backedBy: "`database::*`",
      adapter: "none beyond the `SqlClient` adapter",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-cluster.ts"],
        test: [
          "packages/iii-effect-adapters/tests/map-cluster-runners.test.ts",
        ],
        source: [
          "effect/src/cluster/ClusterWorkflowEngine.ts",
          "effect/src/cluster/ShardingConfig.ts",
        ],
        unverified:
          "One activity per workflow only: no durable sleep, deferred, compensation or kill mid-run.",
        note: `${SCRATCH} The runs poll every 100 ms (\`entityMessagePollInterval\`).`,
      },
    },
    {
      id: "entityproxy-entityproxyserver",
      capability: "`EntityProxy`, `EntityProxyServer`",
      onIii:
        "One contract per entity RPC with the entity id in the payload, derived from the entity's protocol.",
      backedBy: "`serve` from `iii-effect`",
      adapter: "none",
      status: "designed",
      evidence: {
        source: [
          "effect/src/cluster/EntityProxy.ts",
          "effect/src/cluster/EntityProxyServer.ts",
        ],
        unverified:
          "No contract was derived from an entity's protocol and served; `EntityProxy.toRpcGroup` and `toHttpApiGroup` show the shape (`entityId` beside each RPC's payload).",
      },
    },
  ],
};
