import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";

export const III_TELEMETRY_ENABLED = "III_TELEMETRY_ENABLED";

export const localEngineEnvironment = (
  environment: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv => ({
  ...environment,
  [III_TELEMETRY_ENABLED]: "false",
});

export type EngineSpawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

const spawnProcess: EngineSpawn = (command, args, options) =>
  spawn(command, args, options);

/** Start a local iii process with telemetry explicitly off in the child's environment. */
export const startIiiEngine = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
  spawnChild: EngineSpawn = spawnProcess
): ChildProcess =>
  spawnChild(command, args, {
    ...options,
    env: localEngineEnvironment(options.env),
  });
