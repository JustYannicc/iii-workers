// What the live proofs share: a connection of their own to call functions with, polling, the
// order worker as a child process that ends with the proof, and removing the journal a proof wrote.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { openSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { constUndefined } from "effect/Function";
import { call, defineFunction, layer } from "iii-effect";
import type { FunctionSpec } from "iii-effect";
import { stateKeys, stateTake } from "iii-effect/state";

import { scopes } from "../src/index.ts";
import { endsWithThisProcess } from "./children.ts";

const listScopes = defineFunction({
  description: "Every state scope that holds a key.",
  id: "state::list_groups",
  input: Schema.Struct({}),
  output: Schema.Struct({ groups: Schema.Array(Schema.String) }),
});

/** Connect as `name` to the engine at `url` (the SDK's default when undefined). */
export const connect = async (name: string, url: string | undefined) => {
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(
    Layer.buildWithScope(
      layer({
        description: "Drives a live workflow proof.",
        name,
        version: "0.0.0-live",
        ...(url === undefined ? {} : { url }),
      }),
      scope
    )
  );
  return {
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    },
    /** Call a function through the engine; a failure rejects with its JSON. */
    invoke: async <I, O, E>(spec: FunctionSpec<I, O, E>, input: I) =>
      await Effect.runPromise(
        call(spec, input, { timeout: "15 seconds" }).pipe(
          Effect.provideContext(context),
          Effect.mapError((failure) => new Error(JSON.stringify(failure))),
          Effect.orDie
        )
      ),
  };
};
export type Driver = Awaited<ReturnType<typeof connect>>;

/** Poll until `probe` returns a value; undefined after `ms`. A probe that throws counts as not yet. */
export const poll = async <A>(
  probe: () => A | undefined | Promise<A | undefined>,
  ms: number
): Promise<A | undefined> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- polling is sequential by nature
    const value = await Promise.resolve().then(probe).catch(constUndefined);
    if (value !== undefined) {
      return value;
    }
    // oxlint-disable-next-line no-await-in-loop -- polling is sequential by nature
    await sleep(100);
  }
  return undefined;
};

/**
 * Start live/order-worker.ts with `env`, its output appended to `logFile`. It is stopped with
 * this process, on Ctrl-C or SIGTERM too.
 */
export const spawnWorker = (logFile: string, env: Record<string, string>) =>
  endsWithThisProcess(
    spawn(
      process.execPath,
      [path.join(import.meta.dirname, "order-worker.ts")],
      {
        env: { ...process.env, ...env },
        stdio: ["ignore", openSync(logFile, "a"), openSync(logFile, "a")],
      }
    )
  );

/** Send `signal` and wait until the process is gone. */
export const stopWorker = async (
  child: ChildProcess,
  signal: NodeJS.Signals
) => {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const exited = once(child, "exit");
  child.kill(signal);
  await exited;
};

/**
 * Delete every key of a workflow worker's attention scope and of each execution's scope, so the
 * scopes themselves disappear. Returns how many scopes and keys it removed.
 */
export const clearJournal = async (driver: Driver, worker: string) => {
  const { attention, execution } = scopes({ worker });
  const prefix = execution("");
  const { groups } = await driver.invoke(listScopes, {});
  const mine = groups.filter(
    (scope) => scope === attention || scope.startsWith(prefix)
  );
  let keys = 0;
  for (const scope of mine) {
    // oxlint-disable-next-line no-await-in-loop -- a few scopes, one after the other
    const listed = await driver.invoke(stateKeys, { scope });
    for (const key of listed.keys) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of keys
      await driver.invoke(stateTake, { key, scope });
      keys += 1;
    }
  }
  const after = await driver.invoke(listScopes, {});
  const left = after.groups.filter(
    (scope) => scope === attention || scope.startsWith(prefix)
  );
  return { keys, left, scopes: mine.length };
};
